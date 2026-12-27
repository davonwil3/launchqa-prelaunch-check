import http from "node:http";
import net from "node:net";
import type { PolicyDocument } from "../../../packages/contracts/src/index";
import {
  assertResolvedAddresses,
  classifyAddress,
  evaluateUrl,
  isLoopbackAddress,
  type Resolver,
} from "../../../packages/policy/src/network";
import { defaultResolver } from "../../../packages/policy/src/verify";

export type ProxyHandle = {
  port: number;
  blocked: string[];
  close: () => Promise<void>;
};

const UPSTREAM_CONNECT_TIMEOUT_MS = 6_000;

export async function startPolicyProxy(input: {
  policy: PolicyDocument;
  resolver?: Resolver;
  /** Allow GET/HEAD to other public hosts. Private addresses stay blocked. Page choice stays with the caller. */
  allowPublicResources?: boolean;
}): Promise<ProxyHandle> {
  const resolver = input.resolver ?? defaultResolver;
  const blocked: string[] = [];
  let requests = 0;
  const sockets = new Set<net.Socket>();
  const track = (socket: net.Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  async function authorize(rawUrl: string): Promise<{ address: string; addresses: string[]; url: URL } | null> {
    requests += 1;
    if (requests > input.policy.maxRequests) {
      blocked.push(rawUrl);
      return null;
    }
    const verdict = evaluateUrl(rawUrl, {
      mode: input.policy.mode,
      allowedOrigins: input.allowPublicResources ? undefined : input.policy.allowedOrigins,
    });
    if (!verdict.ok) {
      blocked.push(rawUrl);
      return null;
    }
    const resolved = await assertResolvedAddresses(verdict.url.hostname, input.policy.mode, resolver);
    if (!resolved.ok) {
      blocked.push(rawUrl);
      return null;
    }
    const addresses = await resolver(verdict.url.hostname);
    const allowed = addresses.filter((candidate) =>
      input.policy.mode === "dev-fixture" ? isLoopbackAddress(candidate) : classifyAddress(candidate).ok,
    );
    const address = allowed[0];
    if (!address) {
      blocked.push(rawUrl);
      return null;
    }
    return { address, addresses: allowed.slice(0, 3), url: verdict.url };
  }

  const server = http.createServer((request, response) => {
    void (async () => {
      const raw = request.url ?? "";
      const decision = await authorize(raw);
      if (!decision) {
        response.writeHead(403);
        response.end("blocked");
        return;
      }
      const upstream = http.request(
        {
          host: decision.address,
          port: decision.url.port || 80,
          method: request.method,
          path: `${decision.url.pathname}${decision.url.search}`,
          headers: { ...request.headers, host: decision.url.host },
        },
        (upstreamResponse) => {
          let sent = 0;
          response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
          upstreamResponse.on("data", (chunk: Buffer) => {
            sent += chunk.length;
            if (sent > input.policy.maxResponseBytes) {
              upstreamResponse.destroy();
              response.destroy();
              return;
            }
            response.write(chunk);
          });
          upstreamResponse.on("end", () => response.end());
        },
      );
      upstream.on("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end("upstream");
      });
      request.pipe(upstream);
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end("proxy");
    });
  });

  server.on("connect", (request, clientSocket, head) => {
    void (async () => {
      const target = request.url ?? "";
      const [host, portText] = target.split(":");
      const port = portText || "443";
      const decision = await authorize(`https://${host}:${port}/`);
      if (!decision || !clientSocket.writable) {
        clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        clientSocket.end();
        return;
      }
      const connect = (index: number) => {
        const upstream = net.connect(Number(port), decision.addresses[index]!);
        track(upstream);
        const fail = () => {
          upstream.destroy();
          if (index + 1 < decision.addresses.length && !clientSocket.destroyed) connect(index + 1);
          else clientSocket.destroy();
        };
        upstream.setTimeout(UPSTREAM_CONNECT_TIMEOUT_MS, fail);
        upstream.once("error", fail);
        upstream.once("connect", () => {
          upstream.setTimeout(0);
          upstream.removeListener("error", fail);
          clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          const onSocketError = () => {
            upstream.destroy();
            clientSocket.destroy();
          };
          upstream.on("error", onSocketError);
          clientSocket.on("error", onSocketError);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
      };
      clientSocket.once("error", () => clientSocket.destroy());
      connect(0);
    })().catch(() => clientSocket.end());
  });

  server.on("connection", track);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Proxy failed to bind.");
  return {
    port: address.port,
    blocked,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        for (const socket of sockets) socket.destroy();
      }),
  };
}

