'use client'

import React from 'react'
import { ChatWorkspace } from '@/components/ChatWorkspace'
import { PageIntro } from '@/components/PageIntro'

export default function ChatPage() {
  return (
    <div className="space-y-6 animate-enter">
      <PageIntro
        title="Privacy Chat"
        description="Have a multi-turn conversation wrapped by SetuKavach. Every turn is scrubbed for Indian PII and prompt injections before reaching your active local or cloud model."
      />
      <ChatWorkspace />
    </div>
  )
}
