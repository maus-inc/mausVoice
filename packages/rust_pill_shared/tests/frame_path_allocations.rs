//! The per-frame drag path allocates nothing.
//!
//! `DragController::advance` runs on every frame while a pill is held or
//! settling, and `NeighborBuffer::refill` runs beside it once per frame so the
//! seam resolver knows which displays touch the one the pill is on. A heap
//! allocation on either path hands the allocator a lock and the frame a
//! variable cost, which is what the acceptance criteria for the spring-driven
//! drag rule out. This test counts allocations around both, with the buffers
//! warmed first so only growth would be counted, and asserts the count is zero.
//!
//! The counting allocator lives in this test binary only. It wraps the system
//! allocator and touches nothing but two atomics, so it cannot recurse.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};

use rust_pill_shared::drag::{DragBounds, DragController, DragFrame, DragPhase};
use rust_pill_shared::edge::{EdgeWork, MonitorRect, NeighborBuffer};

struct CountingAllocator;

static COUNTING: AtomicBool = AtomicBool::new(false);
static ALLOCATIONS: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count_if_recorded();
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count_if_recorded();
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count_if_recorded();
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

fn count_if_recorded() {
    if COUNTING.load(Ordering::Relaxed) {
        ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
    }
}

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

/// The counter is process wide, so measurements take turns. Without this the
/// two tests, which the harness runs on separate threads, would each be counting
/// the other one's allocations.
static MEASURING: Mutex<()> = Mutex::new(());

fn lock_measurement() -> MutexGuard<'static, ()> {
    MEASURING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Run `measure` and report how many heap allocations it made.
fn allocations_during(measure: impl FnOnce()) -> usize {
    let _turn = lock_measurement();
    ALLOCATIONS.store(0, Ordering::SeqCst);
    COUNTING.store(true, Ordering::SeqCst);
    measure();
    COUNTING.store(false, Ordering::SeqCst);
    ALLOCATIONS.load(Ordering::SeqCst)
}

const FRAME_DT: f64 = 1.0 / 60.0;

fn bounds() -> DragBounds {
    DragBounds {
        min_x: 0.0,
        min_y: 0.0,
        max_x: 1920.0,
        max_y: 1040.0,
    }
}

fn frame(pointer_x: f64, pointer_y: f64, now: f64, held: bool) -> DragFrame {
    DragFrame {
        pointer_x,
        pointer_y,
        now,
        dt: FRAME_DT,
        bounds: bounds(),
        held,
        reduced_motion: false,
        edge_work: Some(EdgeWork::all(1920.0, 1040.0)),
    }
}

#[test]
fn a_whole_gesture_advances_without_touching_the_allocator() {
    let mut drag = DragController::new();
    // Warm the controller so the measurement covers the steady state.
    drag.begin_drag(0.0, 0.0, 400.0, 500.0, 0.0);
    drag.advance(&frame(420.0, 520.0, FRAME_DT, true));
    drag.end_drag(FRAME_DT);
    drag.advance(&frame(420.0, 520.0, 2.0 * FRAME_DT, false));

    let allocations = allocations_during(|| {
        let mut now = 3.0;
        drag.begin_drag(0.0, 0.0, 400.0, 500.0, now);
        // Held tracking across the middle of the work area and into the edge
        // band, where the field applies.
        let mut x = 400.0;
        while x > -40.0 {
            now += FRAME_DT;
            x -= 9.0;
            drag.advance(&frame(x, 500.0, now, true));
        }
        for _ in 0..60 {
            now += FRAME_DT;
            drag.advance(&frame(-40.0, 500.0, now, true));
        }
        // Release at the edge, then run the settle to its completion.
        drag.end_drag(now);
        while drag.phase() == DragPhase::Settling {
            now += FRAME_DT;
            drag.advance(&frame(-40.0, 500.0, now, false));
        }
    });

    assert!(
        drag.phase() == DragPhase::Idle,
        "the measured gesture never finished"
    );
    assert_eq!(
        allocations, 0,
        "the drag frame path allocated {allocations} times"
    );
}

#[test]
fn refilling_the_neighbor_list_reuses_its_allocation() {
    let current = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
    let topology = [
        current,
        MonitorRect::without_id(1920.0, 0.0, 1280.0, 1080.0),
        MonitorRect::without_id(0.0, -1080.0, 1920.0, 1080.0),
    ];
    let mut buffer = NeighborBuffer::default();
    // The first fill is allowed to allocate; everything after it is not.
    buffer.refill(current, &topology);

    let allocations = allocations_during(|| {
        for _ in 0..1_000 {
            buffer.refill(current, &topology);
        }
    });

    assert_eq!(buffer.len(), 2);
    assert_eq!(
        allocations, 0,
        "refilling the neighbor list allocated {allocations} times"
    );
}
