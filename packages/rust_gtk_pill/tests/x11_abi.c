/* Compare the Xlib headers used by this runner with the Rust ABI assertions. */
#include <stddef.h>
#include <X11/Xlib.h>

#define CHECK_OFFSET(field, expected) \
    _Static_assert(offsetof(XWindowAttributes, field) == (expected), "XWindowAttributes." #field)

CHECK_OFFSET(x, 0);
CHECK_OFFSET(y, 4);
CHECK_OFFSET(width, 8);
CHECK_OFFSET(height, 12);
CHECK_OFFSET(border_width, 16);
CHECK_OFFSET(depth, 20);
CHECK_OFFSET(visual, 24);
CHECK_OFFSET(root, 32);
CHECK_OFFSET(class, 40);
CHECK_OFFSET(bit_gravity, 44);
CHECK_OFFSET(win_gravity, 48);
CHECK_OFFSET(backing_store, 52);
CHECK_OFFSET(backing_planes, 56);
CHECK_OFFSET(backing_pixel, 64);
CHECK_OFFSET(save_under, 72);
CHECK_OFFSET(colormap, 80);
CHECK_OFFSET(map_installed, 88);
CHECK_OFFSET(map_state, 92);
CHECK_OFFSET(all_event_masks, 96);
CHECK_OFFSET(your_event_mask, 104);
CHECK_OFFSET(do_not_propagate_mask, 112);
CHECK_OFFSET(override_redirect, 120);
CHECK_OFFSET(screen, 128);
_Static_assert(sizeof(XWindowAttributes) == 136, "XWindowAttributes size");
