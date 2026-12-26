/** Orca refuses a message with undefined in it, so its stand-ins in the tests do the same. */
export function checkMessage(message) {
  if (message === undefined) throw new Error('input: Invalid input')
  if (message !== null && typeof message === 'object') Object.values(message).forEach(checkMessage)
}
