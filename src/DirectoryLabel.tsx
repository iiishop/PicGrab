// Keep the complete text in reading order. Only the leading run may shrink,
// so the browser adds an ellipsis between the two runs when space runs out.
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function splitName(text: string, keep: number) {
  const parts = Array.from(segments.segment(text))
  const cut = parts.length > keep + 2 ? parts.at(-keep)!.index : text.length
  return (
    <>
      <bdi>{text.slice(0, cut)}</bdi>
      {cut < text.length && <i>{text.slice(cut)}</i>}
    </>
  )
}

export function DirectoryLabel({ path }: { path: string }) {
  const start = path.lastIndexOf('/') + 1
  return (
    <>
      {start > 0 && <small className="path-part">{splitName(path.slice(0, start), 6)}</small>}
      <span className="path-part">{splitName(path.slice(start), 3)}</span>
    </>
  )
}
