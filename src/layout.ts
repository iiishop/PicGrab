export type Photo = { uri: string; width: number; height: number }

export function appendPhoto(photos: Photo[], photo: Photo) {
  return photos.some(item => item.uri === photo.uri) ? photos : [...photos, photo]
}

// Heights in column widths. CSS reserves 16% for the paper edge and gap.
export function distribute<T extends Photo>(photos: T[], pinned = new Map<T, number>()) {
  const heights = [0, 0]
  const columns: { photo: T; number: number; ratio: number }[][] = [[], []]
  photos.forEach((photo, index) => {
    const { width, height } = photo
    const ratio = width > 0 && height > 0 ? height / width : 1
    const column = pinned.get(photo) ?? (heights[0] <= heights[1] ? 0 : 1)
    columns[column].push({ photo, number: index + 1, ratio })
    heights[column] += ratio * 0.94 + 0.16
  })
  return columns
}
