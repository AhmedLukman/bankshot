import { shotColors, type ShotKind } from './markers.js'

function Sample({ kind, label }: { kind: ShotKind; label: string }) {
  const color = shotColors[kind]
  return (
    <span>
      <svg aria-hidden="true" width="22" height="16" viewBox="0 0 22 16">
        <path fill={color} d="M0 8 15 4v8Z" />
        {kind === 'enemy' ? (
          <>
            <path
              fill={color}
              stroke="#570e2a"
              strokeWidth="1.6"
              strokeLinejoin="round"
              d="m14 1 7 7-7 7-7-7Z"
            />
            <path fill="white" d="m15 5 3 3-3 3-3-3Z" />
          </>
        ) : (
          <>
            <circle cx="14" cy="8" r="6" fill={color} stroke="#071a32" strokeWidth="1.6" />
            <circle cx={kind === 'own' ? 15 : 14} cy="8" r="3" fill={kind === 'own' ? 'white' : '#073752'} />
          </>
        )}
      </svg>
      {label}
    </span>
  )
}

export function ShotKey({ allies = true }: { allies?: boolean }) {
  return (
    <div className="shotKey" role="group" aria-label="Shot colors and shapes">
      <Sample kind="own" label="Yours" />
      {allies && <Sample kind="ally" label="Ally" />}
      <Sample kind="enemy" label="Enemy" />
    </div>
  )
}
