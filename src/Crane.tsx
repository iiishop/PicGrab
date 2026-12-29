export function Crane({ grounded = false }: { grounded?: boolean }) {
  return (
    <svg className="crane" viewBox="0 0 160 122" aria-hidden="true">
      {grounded && (
        <g>
          <linearGradient id="contact" x1="1" y1="0" x2="0" y2="0">
            <stop stopColor="#25485a" stopOpacity=".36" />
            <stop offset="1" stopColor="#25485a" stopOpacity="0" />
          </linearGradient>
          <path fill="url(#contact)" d="M83 99 55 111 19 109 73 96Z" />
        </g>
      )}
      <circle cx="102" cy="46" r="36" fill="#f29a64" />
      <path fill="#12554f" d="M4 60 27 42 63 74 154 48 83 99 53 89 27 52Z" />
      <path fill="#6eb5a2" d="M27 42 53 89 63 74Z" />
      <path fill="#378879" d="M4 60 27 42 27 52Z M60 76 154 48 82 86Z" />
      <path fill="#19443f" d="M60 76 83 99 97 73Z" />
      <path fill="#0b3433" d="M60 76 88 86 78 91Z" />
      <path fill="#8acaba" d="M60 76 35 7 94 64Z" />
      <path fill="#3f9787" d="M60 76 94 64 135 12Z" />
      <path fill="#247668" d="M60 76 135 12 88 86Z" />
      <path fill="#c4e4d9" d="M35 7 60 76 73 65Z" />
    </svg>
  )
}
