/**
 * The two ids `Layout`'s focus handoff moves between. Their own module because
 * neither owner may hold the constant: `AppHeader` importing from the rail and the
 * rail importing back would be a cycle.
 *
 * `NAV_TRIGGER_ID` is on whichever control OPENS the navigation — the dock's «Ще»
 * below the breakpoint, the sidebar's one button while it is collapsed at and above it.
 * `SIDEBAR_COLLAPSE_ID` is on that same button while the sidebar is open.
 * `SIDEBAR_ID` is the desktop shell around it, which `Layout` asks whether focus is in.
 *
 * AT MOST ONE ELEMENT CARRIES EACH, ALWAYS: the sidebar is mounted only when
 * `desktop` and the dock only when it is not. That is why the dock is conditionally
 * RENDERED and never merely hidden — `getElementById` returns the first match, and a
 * hidden one would take the id from the sidebar's.
 */
export const NAV_TRIGGER_ID = 'app-nav-trigger';
export const SIDEBAR_COLLAPSE_ID = 'app-sidebar-collapse';
export const SIDEBAR_ID = 'app-sidebar';
