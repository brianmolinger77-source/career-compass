import React, { useState } from 'react'
import { setCheckIns } from '../utils/api'

// The weekly check-in switch and answers on a mentee card (THE-188).
export default function CheckInControl({ mentee, checkIn, loading, failed, onChange }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

  const active = Boolean(checkIn && checkIn.active)
  const responses = (checkIn && checkIn.responses) || []

  // A switch that can't be used always says why.
  let reason = ''
  if (failed) reason = 'Could not load check-ins. Refresh to try again.'
  else if (checkIn && checkIn.stoppedBy === 'veteran') reason = 'This veteran asked for the emails to stop.'
  else if (!active && !mentee.email) reason = 'No email address on file for this veteran.'
  const disabled = loading || saving || Boolean(reason)

  async function toggle() {
    setSaving(true)
    setError('')
    try {
      await setCheckIns(mentee.id, !active)
      onChange(!active)
    } catch (err) {
      setError(err.message || 'Could not change check-ins. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="no-print space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-gray-600" id={`checkin-${mentee.id}`}>
          Weekly check-in email: <span className="font-semibold">{loading ? 'Loading…' : active ? 'On' : 'Off'}</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={active}
          aria-labelledby={`checkin-${mentee.id}`}
          aria-describedby={reason ? `checkin-reason-${mentee.id}` : undefined}
          onClick={toggle}
          disabled={disabled}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1F4E79] disabled:opacity-50 ${active ? 'bg-[#1F4E79]' : 'bg-gray-500'}`}
        >
          <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${active ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
      {reason && <p id={`checkin-reason-${mentee.id}`} className="text-xs text-gray-500">{reason}</p>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}

      {responses.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
            className="py-1 text-xs font-medium text-[#1F4E79] hover:underline"
          >
            {open ? 'Hide' : 'Read'} check-in answers ({responses.length})
          </button>
          {open && (
            <div className="mt-1 space-y-3 max-h-72 overflow-y-auto">
              {responses.map(r => (
                <div key={r.submittedAt} className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-2">
                  <p className="text-xs font-semibold text-gray-700">
                    Week {r.week}, {new Date(r.submittedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </p>
                  {r.answers.map(a => (
                    <div key={a.question}>
                      <p className="text-xs text-gray-500">{a.question}</p>
                      <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">{a.answer || 'No answer'}</p>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
