import { Capacitor } from '@capacitor/core'
import { motion, useReducedMotion } from 'motion/react'
import { memo, useState } from 'react'
import { distribute, type Photo } from './layout'

const Print = memo(function Print({ photo, number, ratio }: ReturnType<typeof distribute>[number][number]) {
  const reduced = useReducedMotion()
  const [failed, setFailed] = useState(false)
  return (
    <motion.figure
      initial={reduced ? false : { opacity: 0, y: 10, rotate: number % 2 ? -3 : 3, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, rotate: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 260, damping: 26, delay: reduced ? 0 : ((number - 1) % 4) * 0.04 }}
    >
      <div className="paper">
        <div className="frame" style={{ aspectRatio: 1 / ratio }}>
          {failed ? <span>图片无法读取</span> :
            <img src={Capacitor.convertFileSrc(photo.uri)} alt={`Shaft 新图 ${number}`}
              loading="lazy" decoding="async" onError={() => setFailed(true)} />}
        </div>
      </div>
    </motion.figure>
  )
})

export function Gallery({ photos }: { photos: Photo[] }) {
  return (
    <section className="gallery" aria-label="本次收到的图片">
      {distribute(photos).map((column, index) => (
        <div key={index}>
          {column.map(item => <Print key={item.photo.uri} {...item} />)}
        </div>
      ))}
    </section>
  )
}
