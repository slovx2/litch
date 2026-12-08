import { Fragment } from 'react'
import { Linking, type StyleProp, Text, type TextStyle } from 'react-native'
import { diagnosticLinks } from '../../../../packages/ui/src/app/diagnostic-links.ts'

export function DiagnosticText({
  text,
  style,
  openLink = (url) => void Linking.openURL(url),
}: {
  text: string
  style: StyleProp<TextStyle>
  openLink?: (url: string) => void
}) {
  return (
    <Text style={style}>
      {diagnosticLinks(text).map((part) =>
        part.href ? (
          <Text
            key={part.offset}
            accessibilityRole="link"
            style={{ textDecorationLine: 'underline' }}
            onPress={() => {
              if (part.href) openLink(part.href)
            }}
          >
            {part.text}
          </Text>
        ) : (
          <Fragment key={part.offset}>{part.text}</Fragment>
        ),
      )}
    </Text>
  )
}
