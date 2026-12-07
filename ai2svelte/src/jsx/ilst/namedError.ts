export function namedError(name: string, message: string) {
  const error: Error & { name?: string } = new Error(message);
  error.name = name;
  return error;
}
