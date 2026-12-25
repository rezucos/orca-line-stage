/** Throws an error that reaches the panel or the diff tab with its `code`. */
export function fail(code, message) {
  const error = new Error(message)
  error.code = code
  throw error
}
