# A shared row declares the handlers it forwards

`ListTile` rendered its shell with an explicit handler list and never spread the incoming
props. `SidebarTile` passed `onPointerEnter`, `onPointerLeave`, `onFocus` and `onBlur` from
`useIntentWarmup` through a spread, and TypeScript accepted it because excess properties are
only checked on object literals. All four handlers were dropped, so sidebar route prefetch
never ran on any platform, and no unit test could see it. The WebDriver hover contract found
it in `contracts.spec.ts` on 2026-12-21.

The decision: a shared component declares every handler it forwards in its props type, and a
consumer's spread is checked against that type. A wildcard `...rest` spread is not the fix,
because it moves the same silence one level up.

Two consequences follow. A new handler on a shared row needs a matching line in the props type
and in the shell props, and `ListTile.interaction.test.tsx` covers the pointer path so the
regression fails in the unit suite rather than only in a browser run.

Applies to any shared component that wraps a MUI primitive with an explicit prop list, which is
`ListTile` today. Check for the same shape before adding a handler to another wrapper.
