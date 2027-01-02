// No bank file or transaction data in router state, URLs or persistent storage.
let pending: { file: File; owner: string } | undefined
export function handOffStatement(file: File, owner: string) {
  const entry = { file, owner }
  pending = entry
  setTimeout(() => {
    if (pending === entry) pending = undefined
  }, 30000)
}
export function takeStatement(owner: string) {
  const entry = pending
  pending = undefined
  return owner === entry?.owner ? entry.file : undefined
}
