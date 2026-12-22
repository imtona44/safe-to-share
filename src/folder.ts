// Downloaded packages and Git's own data: huge, and not the person's own files.
const SKIPPED = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__'])

type Listed = { name: string; webkitRelativePath: string }

/** The path inside the chosen folder, or just the name for loose files. */
export const pathOf = (file: Listed) => file.webkitRelativePath.split('/').slice(1).join('/') || file.name

/** Leaves out skipped folders, and puts slow files (documents and pictures) last. */
export function pickFiles<T extends Listed>(all: T[]) {
  const skipped = new Set<string>()
  const files = all.filter((file) => {
    const folder = pathOf(file).split('/').slice(0, -1).find((part) => SKIPPED.has(part))
    if (folder) skipped.add(folder)
    return !folder
  })
  const slowness = ({ name }: T) => (/\.(?:jpe?g|png|webp|hei[cf]|avif|gif|bmp|tiff?)$/i.test(name) ? 2 : /\.(?:pdf|docx|docm|xlsx|xlsm|pptx|pptm|ppsx)$/i.test(name) ? 1 : 0)
  files.sort((a, b) => slowness(a) - slowness(b) || pathOf(a).localeCompare(pathOf(b)))
  return { files, skipped: [...skipped].sort() }
}

type Found = { label: string; whole: string }

/** Separates items that are the same in several files from those in only one. */
export function groupItems<I extends Found, R>(results: (R & { items: I[] })[]) {
  const all = new Map<string, { item: I; spots: { result: R; item: I }[]; files: Set<R> }>()
  // Compares the whole value, as different keys can start the same way.
  const keyOf = (item: Found) => `${item.label}\n${item.whole}`
  for (const result of results) {
    for (const item of result.items) {
      const key = keyOf(item)
      const group = all.get(key) ?? { item, spots: [], files: new Set<R>() }
      group.spots.push({ result, item })
      group.files.add(result)
      all.set(key, group)
    }
  }
  const shared = [...all.values()].filter((group) => group.files.size > 1).sort((a, b) => b.files.size - a.files.size)
  const rest = results
    .map((result) => ({ result, items: result.items.filter((item) => all.get(keyOf(item))!.files.size === 1) }))
    .filter(({ items }) => items.length)
  return { shared, rest }
}
