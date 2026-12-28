# Accessibility audit and remaining work

This note records the Phase 7 review of Galaxy Map Maker against WCAG 2.2 Level AA.
It is an engineering record, not a conformance claim.

Official references used: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) and the
[WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/).

Automated checks, accessibility-tree inspection, and keyboard walkthroughs do
not replace testing with a screen reader. NVDA was not installed on the
machine used for this pass.

## Scope

Reviewed: homepage and campaign selection; Google sign-in, eligibility questions, and terms; galaxy,
system, planet, hex, and warp-gate station views; StrategicView and 3D models;
outliner and details; fleets and detachments; building and recruiting; turns;
battle reports; characters and narratives; sharing and roles; import, export,
backup, and restore; account deletion; privacy, terms, and contact pages.

Gameplay alternatives reuse the existing store actions, play-turn checks, and
server authorization. There is no second game engine.

## Status key

- **Verified pass**: checked in this repository by code review plus automated
  or browser inspection of the implemented behaviour.
- **Partial**: a usable alternative exists, but a remaining gap is documented.
- **Known failure**: a remaining barrier that was observed or left unfixed.
- **Untested**: the criterion applies, but this pass did not verify it with
  the relevant assistive technology or device.
- **Does not apply**: the criterion's condition is not present, with the reason.

## WCAG 2.2 Level AA

| Criterion | Status | Notes |
|---|---|---|
| 1.1.1 Non-text Content | Partial | Visual maps, globes, and district models remain. Systems, hex, fleet, and station-corridor lists plus details panels provide gameplay text. Decorative nebula and glow effects are not described. 3D scenes themselves have no full text equivalent. |
| 1.2.1 Audio-only and Video-only (Prerecorded) | Does not apply | The application has no prerecorded audio or video media. |
| 1.2.2 Captions (Prerecorded) | Does not apply | No prerecorded synchronized media. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) | Does not apply | No prerecorded video. |
| 1.2.4 Captions (Live) | Does not apply | No live audio. |
| 1.2.5 Audio Description (Prerecorded) | Does not apply | No prerecorded video. |
| 1.3.1 Info and Relationships | Partial | Dialogs, labels, lists, and status regions use native semantics. Main inspector name, type, classification, owner, star class, and notes fields are associated with their controls. Some dense editor fields still need a screen-reader pass. |
| 1.3.2 Meaningful Sequence | Partial | Skip link, header, main, and panels follow a logical order. Map drawing order is visual; the lists are the structured sequence. |
| 1.3.3 Sensory Characteristics | Verified pass | Instructions name controls and lists, not only shape or position. |
| 1.3.4 Orientation | Verified pass | The layout is not locked to one orientation. |
| 1.3.5 Identify Input Purpose | Partial | Account and campaign fields use visible labels. Autocomplete tokens are not set on every personal field. |
| 1.4.1 Use of Color | Partial | Ownership, selection, hostility, and errors also use names, labels, borders, or text. Territory overlays and some map markers still rely heavily on colour, with names in lists. Station detachments now show a faction initial as well as colour. |
| 1.4.2 Audio Control | Does not apply | The application does not play automatic audio. |
| 1.4.3 Contrast (Minimum) | Partial | HUD text colours were checked against void and panel backgrounds. User-chosen faction colours can still produce low-contrast overlays. Google's sign-in button is third-party. |
| 1.4.4 Resize Text | Partial | Browser zoom is supported. Some HUD labels are small and dense at 200% and need a manual zoom pass. |
| 1.4.5 Images of Text | Verified pass | Interface text is real text. Faction symbols may include images, with the faction name beside them. |
| 1.4.10 Reflow | Partial | The header wraps, the maps menu no longer reserves a 16rem gutter below the medium breakpoint, and Details overlays the map on narrow screens. Galaxy and 3D maps keep a two-dimensional layout; lists remain available. A full 320 CSS-pixel pass still needs manual confirmation after this change. |
| 1.4.11 Non-text Contrast | Partial | Focus rings and control borders were strengthened. User faction colours and map fills can still fall below 3:1 against neighbouring terrain. |
| 1.4.12 Text Spacing | Untested | Controls can wrap, but a user stylesheet that increases letter, word, and line spacing was not applied in this pass. |
| 1.4.13 Content on Hover or Focus | Partial | Titles and hover labels exist. A full hover/focus persistence check was not completed. |
| 2.1.1 Keyboard | Partial | Menus, dialogs, overview lists, Navigate, hex list, station corridor list, fleet destinations, recruit/build controls, battle reports, turns, sharing, and import/export are keyboard operable. Some editor placement still starts from a mode button and then uses the hex or corridor list. Map drag remains pointer-oriented, with list alternatives. |
| 2.1.2 No Keyboard Trap | Partial | Shared dialogs, remaining custom dialogs, and destructive confirmations trap Tab and restore focus. Escape closes them. |
| 2.1.4 Character Key Shortcuts | Verified pass | Single-character shortcuts are not used for essential commands. Escape closes dialogs and goes back. |
| 2.2.1 Timing Adjustable | Does not apply | Sessions expire, but that is an authentication limit rather than a content time limit. Recovery text tells the user to sign in again. |
| 2.2.2 Pause, Stop, Hide | Partial | Reduced motion stops decorative globe spin, warp-gate pulse, fleet tweening, zoom easing, and chronicle flash. Timeline playback is user-started. |
| 2.3.1 Three Flashes or Below Threshold | Verified pass | No flashing content above the threshold was introduced. Chronicle flash is brief and skipped under reduced motion. |
| 2.4.1 Bypass Blocks | Verified pass | Skip to map is present. |
| 2.4.2 Page Titled | Verified pass | The app and policy pages have titles. |
| 2.4.3 Focus Order | Partial | Dialogs move focus in and restore it. Map objects stay out of the tab order so lists and the navigator carry keyboard focus. |
| 2.4.4 Link Purpose (In Context) | Verified pass | Policy and navigation links use descriptive text. |
| 2.4.5 Multiple Ways | Partial | Galaxy contents can be reached from the map, overview lists, and Navigate. This is an application, not a document set. |
| 2.4.6 Headings and Labels | Partial | Major panels have headings. Some compact HUD labels remain terse. |
| 2.4.7 Focus Visible | Verified pass | Global `:focus-visible` styles are present. |
| 2.4.11 Focus Not Obscured (Minimum) | Partial | Dialogs are centred overlays. The page uses scroll padding for the sticky header. Focus coverage at 200% zoom still needs a manual check. |
| 2.5.1 Pointer Gestures | Partial | Map pan and globe rotate use drag. Keyboard lists and Navigate provide the same selection and movement actions. |
| 2.5.2 Pointer Cancellation | Verified pass | Primary actions use click/activation rather than down-events. |
| 2.5.3 Label in Name | Partial | Visible button text is generally the accessible name. Icon-only controls have `aria-label`s. |
| 2.5.4 Motion Actuation | Does not apply | The application does not use device motion. |
| 2.5.7 Dragging Movements | Partial | Galaxy editing can drag stars. Edit Galaxy contents and inspector fields provide non-drag alternatives for creating and editing systems and planets. |
| 2.5.8 Target Size (Minimum) | Partial | Primary HUD buttons and the main close buttons are at least 24 CSS pixels. A few dense list delete controls still need a manual measurement. |
| 3.1.1 Language of Page | Verified pass | `lang="en"` is set on the app and policy pages. |
| 3.1.2 Language of Parts | Does not apply | The interface is English. User campaign text is not marked by language. |
| 3.2.1 On Focus | Verified pass | Focusing a control does not change context by itself. |
| 3.2.2 On Input | Verified pass | Changing a field does not automatically navigate away. |
| 3.2.3 Consistent Navigation | Verified pass | Maps, Navigate, Details, and overview stay in the same header. |
| 3.2.4 Consistent Identification | Verified pass | Repeated actions keep the same names. |
| 3.2.6 Consistent Help | Partial | Contact, privacy, terms, and accessibility pages are linked from the policy set. In-app help is the details and status text. |
| 3.3.1 Error Identification | Partial | Rejected moves, save failures, conflicts, and session expiry show text. The eligibility form names each invalid field, links the message to it, and focuses the first one. A full form-error pass of every editor field is still manual. |
| 3.3.2 Labels or Instructions | Partial | Account, eligibility, share, battle, chronicle, and the main inspector fields have labels. Some dense editor inputs still need a screen-reader pass. |
| 3.3.3 Error Suggestion | Partial | Conflict and rejected-action text says the latest version is loaded and that held actions can be retried or discarded. |
| 3.3.4 Error Prevention (Legal, Financial, Data) | Verified pass | Destructive map delete, restore, and account deletion ask for confirmation. Account deletion lists owned campaigns, requires a checked acknowledgement and a final confirmation, and asks for the same Google account again if the site last accepted a Google identity confirmation more than 15 minutes ago. |
| 3.3.7 Redundant Entry | Partial | Campaign data is stored and reused. Sign-in is Google's flow. |
| 3.3.8 Accessible Authentication (Minimum) | Partial | Sign-in uses Google Identity Services. The site does not add a cognitive puzzle. GIS keyboard and screen-reader behaviour remains third-party. |
| 4.1.2 Name, Role, Value | Partial | Dialogs, buttons, and status regions expose names and roles. Canvas/WebGL maps are not themselves operable widgets; lists are. |
| 4.1.3 Status Messages | Partial | Save state, turn changes, rejected moves, and sync hints use polite live regions. Identical poll hints are not rewritten. Screen-reader announcement timing is untested without NVDA. |

## Remaining barriers

Severity: **blocker** prevents an important task; **major** makes a task hard;
**minor** is a remaining inconvenience.

| Issue | Severity | Blocks essential workflow? |
|---|---|---|
| Screen-reader testing with NVDA or equivalent has not been done | major | Unknown until tested. Keyboard paths exist for the listed workflows. |
| Google sign-in button and popup are third-party | major | Can block cloud sign-in if GIS is unusable with a given assistive technology. Local editing remains available. |
| User-chosen faction colours can fail overlay contrast | major | Does not block play if names and lists are used. Map reading by colour alone can fail. |
| 3D globes, hex terrain, and district models have no full scene description | major | Does not block play when the hex, station, and details lists are used. |
| Dense inspector and editor screens have not had a full screen-reader pass | major | May make some edits slower. Core create/edit fields are labelled in the main inspector. |
| A few dense list delete controls may still be under 24 CSS pixels | minor | Does not by itself block a workflow. |
| Browser zoom, 320-pixel reflow, text spacing, and focus-not-obscured still need a manual pass | major | Unknown until tested. |

## Keyboard workflows

These workflows are intended to be completable without a mouse, using existing
store actions:

- Create and edit galaxies, systems, and planets from Maps, New galaxy, Edit
  Galaxy, and the details panel.
- Navigate strategic maps from Navigate, the hex list, and the station
  corridor list.
- Move fleets from destination buttons and detachments from hex or corridor
  move buttons.
- Recruit and construct from the details panel, then place a building on a
  selected hex with Build on hex.
- Submit battle reports from the resolve dialogs.
- Manage characters and narrative entries from overview and inspector forms.
- End turns and start rounds from the play HUD.
- Share galaxies and manage memberships from the share panel.
- Import, export, and restore campaigns from the maps menu and inspector.

## Manual checks still required

NVDA is not installed. Complete the walkthrough in the completion report:
keyboard-only play, focus visibility, NVDA, 200% zoom, reduced motion, and
colour-vision checks.

## Outstanding Phase 6 decisions

These remain operator decisions. They did not block the accessibility work.

- The operator’s legal name and mailing address.
- DMCA registration details. Registration is deliberately deferred for the
  controlled invite-only beta and is not an immediate technical release blocker.
- LLC formation, also deliberately deferred for that beta.
- Business licensing determination, which remains outstanding.
- Legal review of the age rule and of which accessibility duties apply.
- Approval of the draft privacy policy, terms, contact page, and accessibility statement.
- Review of the December 2026 security incident.

Privacy and terms pages remain drafts. Public registration stays disabled.

## Launch note

A responsible public launch still needs the remaining major items above,
especially a real screen-reader pass, GIS behaviour, and faction-colour
contrast. Automated checks alone are not enough to claim WCAG conformance.
