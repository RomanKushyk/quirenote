import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { Body, Button, Head, Hr, Html, Img, Link, Preview, Section, Text } from 'react-email';

import type { Lang } from '@quirenote/core/money';

import { SHARED, SUPPORT } from './copy';
import { GLASS, PALETTE, SHADOW_GLASS } from './palette';
import { PLATE } from './plate';

const L = PALETTE.light;
const D = PALETTE.dark;
const SANS = "Manrope, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', Menlo, Consolas, 'Courier New', monospace";

// The spec's role table: mail sets the body at 16, not the app's 13.
const BODY: CSSProperties = { fontSize: 16, lineHeight: '24px', margin: '16px 0 0', color: L.ink };
const SMALL: CSSProperties = { fontSize: 13, lineHeight: '18px', color: L.muted };
const LABEL: CSSProperties = {
  fontSize: 12,
  lineHeight: '16px',
  fontWeight: 600,
  letterSpacing: '.04em',
  color: L.muted,
  margin: 0,
};

/** The shape system's radius, round(short side × 0.26). */
const radius = (side: number) => Math.round(side * 0.26);

// Spots 3 and 4 sit higher than the app's, so the glow ends inside the message: in a taller pane
// the app's places leave a hard line where the message stops.
const SPOTS = [
  '420px at 85% 0%',
  '380px at 10% 15%',
  '420px at 20% calc(100% - 286px)',
  '380px at 95% calc(100% - 259px)',
];
const glow = (theme: 'light' | 'dark') =>
  GLASS[theme].glow
    .map(
      ({ rgb, peak }, i) =>
        `radial-gradient(circle ${SPOTS[i]},rgba(${rgb},${peak}),rgba(${rgb},0) 68%)`,
    )
    .join(',');

const LIT = `1px solid ${GLASS.light['glass-bevel-top']}`;
const SHADED = `1px solid ${GLASS.light['glass-bevel-bottom']}`;
const { 'glass-bevel-top': DARK_LIT, 'glass-bevel-bottom': DARK_SHADED } = GLASS.dark;
/** In `border-color`'s order: top, right, bottom, left. */
const DARK_EDGE = [DARK_LIT, DARK_SHADED, DARK_SHADED, DARK_LIT].join(' ');

// Light is inline, so a client that drops <style> still paints it; dark wins by !important.
// Body copies its background onto a classless inner cell, so the page rule reaches it by position.
// The glow is here and never inline: Gmail on Android draws no inline gradient. It is a
// `background-image` because a client that cannot read one drops a whole shorthand, colour included.
const STYLE = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font-size:inherit!important;font-family:inherit!important;font-weight:inherit!important;line-height:inherit!important}
.qn-glow{background-image:${glow('light')}}
@media (prefers-color-scheme:dark){
.qn-page,.qn-page>table>tbody>tr>td{background-color:${D.page}!important}
.qn-glow{background-image:${glow('dark')}!important}
.qn-card{background:${D.card}!important;border-color:${DARK_EDGE}!important;box-shadow:none!important}
.qn-ink{color:${D.ink}!important}
.qn-muted{color:${D.muted}!important}
.qn-panel{background:${D.panel}!important}
.qn-rule{border-color:${D.hairline}!important}
.qn-button{background:${D.accent}!important;border-color:${D.accent}!important;color:${D['accent-fg']}!important}
.qn-link{color:${D.accent}!important}
.qn-mark-light{display:none!important}
.qn-mark-dark{display:block!important}
}
@media (max-width:599px){
.qn-outer{padding:12px!important}
.qn-inner{padding:22px!important}
.qn-button{display:block!important;text-align:center!important}
.qn-h1{margin-top:24px!important;font-size:22px!important;line-height:28px!important}
}`;

export function Layout(props: {
  language: Lang;
  origin: string;
  subject: string;
  preheader: string;
  heading?: string;
  footer: string;
  content: ReactNode;
}) {
  const { language, origin, subject, preheader, heading = subject, footer, content } = props;
  const shared = SHARED[language];
  const mark = (theme: 'light' | 'dark') => (
    <Img
      className={`qn-mark-${theme}`}
      src={PLATE[theme]}
      width="40"
      height="40"
      alt="Quirenote"
      // `mso-hide` is Outlook's own property, which React's style type does not list.
      style={theme === 'dark' ? ({ display: 'none', msoHide: 'all' } as CSSProperties) : undefined}
    />
  );
  return (
    <Html lang={language} dir="ltr">
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{subject}</title>
        <style>{STYLE}</style>
      </Head>
      <Body
        className="qn-page"
        lang={language}
        dir="ltr"
        style={{ margin: 0, padding: 0, background: L.page, fontFamily: SANS }}
      >
        <Preview useTitleTag={false}>{preheader}</Preview>
        <div
          className="qn-glow"
          lang={language}
          dir="ltr"
          role="article"
          aria-roledescription="email"
          aria-label={subject}
        >
          <span data-mso-marker="open" />
          <Section tdClassName="qn-outer" style={{ maxWidth: 600, padding: 24 }}>
            <Section
              className="qn-card"
              tdClassName="qn-inner"
              style={{
                background: L.card,
                // Per side: classic Outlook does not let `border-color` override `border`.
                borderTop: LIT,
                borderRight: SHADED,
                borderBottom: SHADED,
                borderLeft: LIT,
                borderRadius: 24,
                borderCollapse: 'separate',
                boxShadow: SHADOW_GLASS,
                padding: 28,
              }}
            >
              <table
                role="presentation"
                cellPadding="0"
                cellSpacing="0"
                border={0}
                data-skip-in-text="true"
              >
                <tbody>
                  <tr>
                    <td style={{ width: 40, paddingRight: 12, verticalAlign: 'middle' }}>
                      {mark('light')}
                      {mark('dark')}
                    </td>
                    <td
                      className="qn-ink"
                      style={{
                        verticalAlign: 'middle',
                        fontSize: 17,
                        fontWeight: 600,
                        color: L.ink,
                      }}
                    >
                      quirenote
                    </td>
                  </tr>
                </tbody>
              </table>
              <h1
                className="qn-ink qn-h1"
                style={{
                  margin: '32px 0 0',
                  fontSize: 26,
                  lineHeight: '32px',
                  fontWeight: 600,
                  color: L.ink,
                }}
              >
                {heading}
              </h1>
              <Paragraph>{shared.greeting}</Paragraph>
              {content}
              <Paragraph style={{ marginTop: 24 }}>
                {shared.closing[0]}
                <br />
                {shared.closing[1]}
              </Paragraph>
              <Hr
                className="qn-rule"
                style={{
                  margin: '24px 0 16px',
                  border: 'none',
                  borderTop: `1px solid ${L.hairline}`,
                }}
              />
              <Text className="qn-muted" data-text-footer="true" style={{ ...SMALL, margin: 0 }}>
                {withSupportLink(footer, 'qn-muted', L.muted)}
              </Text>
              <Text
                className="qn-muted"
                data-text-footer="true"
                style={{ ...SMALL, margin: '8px 0 0' }}
              >
                Quirenote ·{' '}
                <Link
                  className="qn-muted"
                  href={origin}
                  style={{ color: L.muted, textDecoration: 'underline' }}
                >
                  <span data-skip-in-text="true">{new URL(origin).host}</span>
                </Link>
              </Text>
            </Section>
          </Section>
          <span data-mso-marker="close" />
        </div>
      </Body>
    </Html>
  );
}

/** Each mention of the support address as a link of ours: Gmail paints a bare one its own blue. */
function withSupportLink(text: string, className: string, color: string): ReactNode {
  return text.split(SUPPORT).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <Link
          className={className}
          href={`mailto:${SUPPORT}`}
          style={{ color, textDecoration: 'underline' }}
        >
          {SUPPORT}
        </Link>
      )}
      {part}
    </Fragment>
  ));
}

export function Paragraph(props: { children: ReactNode; style?: CSSProperties }) {
  return (
    <Text className="qn-ink" style={{ ...BODY, ...props.style }}>
      {props.children}
    </Text>
  );
}

/** The labelled values of a message, as live text in a panel: the address in the body face,
 *  a password or code in the mono stack. */
export function Credential(props: { rows: { label: string; value: string; secret?: boolean }[] }) {
  return (
    <Section
      className="qn-panel"
      style={{
        marginTop: 16,
        background: L.panel,
        // The import dialog's panel, not the height rule: by height the box is rounder than the card.
        borderRadius: 16,
        borderCollapse: 'separate',
        padding: '16px 20px',
      }}
    >
      {props.rows.map((row, i) => (
        <div key={row.label} style={{ marginTop: i === 0 ? 0 : 12 }}>
          <p className="qn-muted" style={LABEL}>
            {row.label}
          </p>
          <p
            className="qn-ink"
            style={
              row.secret
                ? {
                    margin: 0,
                    fontFamily: MONO,
                    fontSize: 22,
                    lineHeight: '28px',
                    fontWeight: 700,
                    letterSpacing: '.08em',
                    color: L.ink,
                  }
                : {
                    margin: 0,
                    fontSize: 16,
                    lineHeight: '24px',
                    // A long address would widen the card past a phone; Gmail strips `overflow-wrap`.
                    wordBreak: 'break-word',
                    color: L.ink,
                  }
            }
          >
            {row.value}
          </p>
        </div>
      ))}
    </Section>
  );
}

/** The one primary action, and under it, always, the full URL as a link. */
export function Action(props: { language: Lang; label: string; href: string }) {
  return (
    <>
      <Section style={{ marginTop: 24 }}>
        <Button
          className="qn-button"
          data-action="true"
          href={props.href}
          style={{
            background: L.accent,
            border: `1px solid ${L.accent}`,
            borderRadius: radius(44),
            color: L['accent-fg'],
            fontSize: 16,
            lineHeight: '20px',
            fontWeight: 600,
            padding: '11px 24px',
          }}
        >
          {props.label}
        </Button>
      </Section>
      <Text className="qn-muted" style={{ ...SMALL, margin: '10px 0 0' }}>
        <span data-skip-in-text="true">{SHARED[props.language].orOpen} </span>
        <Link
          className="qn-link"
          href={props.href}
          style={{ color: L.accent, textDecoration: 'underline' }}
        >
          {props.href}
        </Link>
      </Text>
    </>
  );
}

/** The “if it was not you” block: a rule above, the lead in bold. */
export function Note(props: { lead: string; children: string }) {
  return (
    <div
      className="qn-rule"
      style={{ marginTop: 24, paddingTop: 16, borderTop: `1px solid ${L.hairline}` }}
    >
      <Text className="qn-ink" style={{ ...BODY, margin: 0 }}>
        <strong>{props.lead}</strong> {withSupportLink(props.children, 'qn-link', L.accent)}
      </Text>
    </div>
  );
}
