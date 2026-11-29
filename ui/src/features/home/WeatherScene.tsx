const skies = new Map([
  ['Clear', 'sun'], ['Clear night', 'moon'], ['Mostly clear', 'partly'], ['Partly cloudy', 'partly'],
  ['Mostly clear night', 'night-cloud'], ['Partly cloudy night', 'night-cloud'], ['Overcast', 'cloud'], ['Fog', 'fog'], ['Drizzle', 'drizzle'],
  ['Rain', 'rain'], ['Showers', 'rain'], ['Snow', 'snow'], ['Snow showers', 'snow'], ['Thunderstorm', 'storm'],
])

const cloud = 'M14 26a6 6 0 0 1 1-12 9 9 0 0 1 17-1 7 7 0 1 1 1 13Z'

/** A decorative miniature; the condition beside the temperature is the accessible reading. */
export function WeatherScene({ condition }: { condition: string }) {
  const sky = skies.get(condition)
  if (!sky) return null
  const clear = sky === 'sun' || sky === 'moon'
  return (
    <svg aria-hidden="true" data-sky={sky} viewBox="0 0 52 38" className="home-weather ml-auto h-9 w-14 shrink-0 self-center overflow-visible" fill="none" strokeWidth="1.5" strokeLinecap="round">
      {(sky === 'sun' || sky === 'partly') && <g transform={clear ? 'translate(26 19)' : 'translate(33 12)'} stroke="var(--hb-sun)">
        <circle r="6" fill="currentColor" className="text-sun/30" />
        <g className="sky-rays">{Array.from({ length: 8 }, (_, i) => <path key={i} d="M0 -9v-3" transform={`rotate(${i * 45})`} />)}</g>
      </g>}
      {(sky === 'moon' || sky === 'night-cloud') && <path className="sky-drift" d="M33 4a11 11 0 1 0 8 17A12 12 0 0 1 33 4Z" stroke="var(--hb-sun)" fill="var(--hb-surface)" />}
      {!clear && <>
        {sky === 'cloud' && <path d={cloud} transform="translate(12 1) scale(.85)" fill="var(--hb-border)" />}
        <path d={cloud} className="sky-drift" stroke="var(--hb-muted)" fill="var(--hb-surface)" />
      </>}
      {sky === 'fog' && <path className="sky-drift" d="M9 30h19m-10 4h20" stroke="var(--hb-muted)" />}
      {(sky === 'rain' || sky === 'drizzle' || sky === 'snow') && [16, 24, 32].map((x, i) => (
        <g key={x} className="sky-fall" style={{ animationDelay: `${i * -0.37}s` }}>
          {sky === 'snow' ? <circle cx={x} cy="30" r="1.5" fill="var(--hb-muted)" /> : <path d={`M${x} 29l-2 ${sky === 'rain' ? 4 : 2}`} stroke="var(--hb-muted)" />}
        </g>
      ))}
      {sky === 'storm' && <path d="m26 23-5 8h5l-2 6 9-11h-6l3-3Z" fill="var(--hb-sun)" />}
    </svg>
  )
}
