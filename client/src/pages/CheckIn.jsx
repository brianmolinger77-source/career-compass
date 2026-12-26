import React, { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { getCheckInForm, submitCheckIn, stopCheckIns } from '../utils/api'

const PROBLEMS = {
  not_found: 'This link does not work. Try opening it again from your email.',
  expired: 'This check-in has closed. You can use the link in your next email.'
}

// A veteran has several of these emails, so say which one this link came from.
function problemText({ error, week }) {
  if (error === 'already_answered') {
    return `You already answered the week ${week} check-in. Thank you. If you have a newer email from us, use the link in that one.`
  }
  return PROBLEMS[error]
}

// The form behind the link in the weekly check-in email (THE-188). No login:
// the link is the permission. Opening it changes nothing; only the buttons do.
export default function CheckIn() {
  const { token } = useParams()
  const [form, setForm] = useState(null)
  const [problem, setProblem] = useState(null)
  const [answers, setAnswers] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [stopped, setStopped] = useState(false)

  useEffect(() => {
    getCheckInForm(token)
      .then(data => {
        setForm(data)
        setAnswers(data.questions.map(() => ''))
      })
      .catch(err => setProblem(err.data || {}))
  }, [token])

  async function handleSubmit(e) {
    e.preventDefault()
    if (!answers.some(a => a.trim())) {
      setError('Answer at least one question before you send.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await submitCheckIn(token, answers)
      setSent(true)
    } catch (err) {
      setError(problemText(err.data || {}) || 'Your answers were not saved. They are still here, so please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function handleStop() {
    setBusy(true)
    setError('')
    try {
      await stopCheckIns(token)
      setStopped(true)
    } catch (_) {
      setError('That did not work, so the emails are still on. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  let body
  if (stopped) {
    body = <p role="status" className="text-gray-700">The weekly emails are off. You can still use your Career Compass page any time.</p>
  } else if (sent) {
    body = <p role="status" className="text-gray-700">Thank you. Your mentor will read what you wrote.</p>
  } else if (problem) {
    body = <p role="status" className="text-gray-700">{problemText(problem) || 'The page did not load. Try again in a moment.'}</p>
  } else if (!form) {
    body = <p className="text-gray-500">Loading...</p>
  } else {
    body = (
      <form onSubmit={handleSubmit} className="space-y-5">
        <p className="text-sm text-gray-600">
          Answer what you can. Your mentor will read this, so please leave out anything classified or sensitive.
        </p>
        {form.questions.map((question, i) => (
          <div key={question}>
            <label htmlFor={`q${i}`} className="block text-sm font-medium text-gray-700 mb-1">{question}</label>
            <textarea
              id={`q${i}`}
              rows={3}
              maxLength={form.maxLength}
              value={answers[i]}
              onChange={e => setAnswers(prev => prev.map((a, j) => (j === i ? e.target.value : a)))}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-[#1F4E79]"
            />
          </div>
        ))}
        <button
          type="submit"
          disabled={busy}
          className="w-full bg-[#C65911] hover:bg-[#a34a0e] text-white font-semibold py-2.5 rounded-lg transition-colors disabled:opacity-60"
        >
          {busy ? 'Sending...' : 'Send answers'}
        </button>
      </form>
    )
  }

  const canStop = !stopped && (form || (problem && ['already_answered', 'expired'].includes(problem.error)))

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-[#1F4E79] px-6 py-5">
        <div className="max-w-lg mx-auto">
          <h1 className="text-2xl font-bold text-white">Career Compass</h1>
          <p className="text-blue-200 text-sm mt-0.5">Weekly check-in{form ? `, week ${form.week} of 6` : ''}</p>
        </div>
      </div>
      <div className="max-w-lg mx-auto px-4 py-8">
        <div className="bg-white rounded-2xl shadow-md p-6 space-y-5">
          {body}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          {canStop && (
            <div className="border-t border-gray-200 pt-4">
              <button
                type="button"
                onClick={handleStop}
                disabled={busy}
                className="py-1 text-sm text-gray-600 underline hover:text-gray-900 disabled:opacity-60"
              >
                Stop these weekly emails
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
