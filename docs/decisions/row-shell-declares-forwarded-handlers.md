# A shared row forwards the handlers it is given, through one typed object

`ListTile` rendered its shell with an explicit handler list and never spread the incoming
props. `SidebarTile` passed `onPointerEnter`, `onPointerLeave`, `onFocus` and `onBlur` from
`useIntentWarmup` through a spread, and TypeScript accepted it because excess properties are
only checked on object literals. All four handlers were dropped, so sidebar route prefetch
never ran on any platform, and no unit test could see it. The WebDriver hover contract found
it in `contracts.spec.ts` on 2026-12-21.

The first fix named the four handlers as four props. That worked and it grew the row's prop
list to nineteen, which the changed-code audit flagged as cognitive complexity. The shape was
wrong, not the count. A shared row that names handlers one at a time will drop the next one
someone adds, and its prop list grows with every caller's needs.

The decision: the row takes one `shellHandlers` object, typed as a `Pick` of
`React.HTMLAttributes<HTMLElement>`, and spreads it onto the shell element. A handler outside
that `Pick` fails at the call site, which is loud, instead of being dropped by the spread,
which was silent. A new handler needs one entry in the `Pick` and no change in the render.

A wildcard `...rest` spread is still not the fix. It would forward `onClick` and every other
attribute onto the shell beside the row's own handlers, so a caller could fire two actions.

Two consequences follow. `ListTile.interaction.test.tsx` covers the pointer path so the
regression fails in the unit suite rather than only in a browser run. Any shared component
that wraps a MUI primitive with an explicit prop list has the same shape, and should take a
typed handler object rather than one prop per event.
