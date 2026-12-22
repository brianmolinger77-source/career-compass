import React from 'react'

// One home for the wording that sits above AI output (THE-157).
const TEXT = {
  feedback: "AI wrote this from what you entered. It's a starting point, not a verdict, and it can get things wrong. You know your story best.",
  draft: "AI wrote this draft from what you entered. Check every fact, and change anything that isn't right or doesn't sound like you before you use it."
}

export default function StartingPointNote({ kind = 'feedback', className = '' }) {
  return (
    <p className={`text-sm text-gray-700 leading-relaxed bg-gray-100 rounded-lg px-4 py-3 ${className}`}>
      {TEXT[kind]}
    </p>
  )
}
