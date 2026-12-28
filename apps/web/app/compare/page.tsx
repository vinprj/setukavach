'use client'

import React from 'react'
import { ModelCompareWorkspace } from '@/components/ModelCompareWorkspace'
import { PageIntro } from '@/components/PageIntro'

export default function CompareModelsPage() {
  return (
    <div className="space-y-6 animate-enter">
      <PageIntro
        title="Compare Models"
        description="Run the same masked prompt across up to 3 local or cloud models side by side to compare safety, Hinglish accuracy, reasoning traces, and latency."
      />
      <ModelCompareWorkspace />
    </div>
  )
}
