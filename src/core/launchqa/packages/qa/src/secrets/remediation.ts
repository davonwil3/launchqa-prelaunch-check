const PROVIDER_LABEL: Record<string, string> = {
  stripe_secret: "Stripe",
  stripe_restricted: "Stripe",
  supabase_secret: "Supabase",
  supabase_service_jwt: "Supabase",
  openai: "OpenAI",
  anthropic: "Anthropic",
  aws_access_key: "AWS",
  aws_secret_key: "AWS",
  github_token: "GitHub",
  private_key: "certificate or key",
  database_url: "database",
  slack_token: "Slack",
  sendgrid: "SendGrid",
  twilio: "Twilio",
  npm_token: "npm",
  google_service_account: "Google Cloud",
  groq: "Groq",
  huggingface: "Hugging Face",
  replicate: "Replicate",
  generic_secret: "service",
  jwt_possible: "service",
  google_api_key: "Google Cloud",
};

export function remediationFor(keyType: string, disposition: "needs_fixing" | "worth_a_look"): string {
  if (disposition === "worth_a_look") {
    return "Check whether this value is a real secret. If it is, replace it and move it to the server.";
  }
  const provider = PROVIDER_LABEL[keyType] ?? "provider";
  const label = keyType.replace(/_/g, " ");
  return (
    `This ${label} key is visible to anyone who opens the site. ` +
    `1) Replace (rotate) the key in the ${provider} dashboard, because anyone may already have copied it. ` +
    `2) Remove it from the site's front-end code and keep it on the server, for example in a server-only environment setting. ` +
    `3) Check the provider's logs for unexpected use.`
  );
}