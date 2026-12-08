import { Fragment } from 'react'
import { diagnosticLinks } from '../app/diagnostic-links.ts'
import { ExternalLink } from './ExternalLink.tsx'

export function DiagnosticText({ text, openInSystem }: { text: string; openInSystem?: boolean }) {
  return (
    <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {diagnosticLinks(text).map((part) =>
        part.href ? (
          <ExternalLink key={part.offset} href={part.href} openInSystem={openInSystem ?? false}>
            {part.text}
          </ExternalLink>
        ) : (
          <Fragment key={part.offset}>{part.text}</Fragment>
        ),
      )}
    </span>
  )
}
