export type IdSource = {
  next: (prefix: string) => string;
};

export function sequentialIds(start = 0): IdSource {
  let n = start;
  return {
    next(prefix: string) {
      n += 1;
      return `${prefix}-${n}`;
    },
  };
}

export function randomIds(): IdSource {
  return {
    next(prefix: string) {
      return `${prefix}-${crypto.randomUUID()}`;
    },
  };
}
