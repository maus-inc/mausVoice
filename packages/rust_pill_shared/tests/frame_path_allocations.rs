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
//! allocator and touches only a pair of thread-local `Cell`s, so it cannot
//! recurse. Counting is per thread because a process-wide count also sees the
//! test harness printing on its own thread, and a measurement a few frames long
//! would pick that up as if the drag path had allocated.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use rust_pill_shared::boundary::{
    body_plan_for, pill_transform, BoundaryRig, PillTransform, WindowContact,
};
use rust_pill_shared::drag::{DragBounds, DragController, DragFrame, DragPhase};
use rust_pill_shared::edge::{EdgeWork, MonitorRect, NeighborBuffer};

struct CountingAllocator;

thread_local! {
    /// Whether this thread is inside a measurement right now.
    static ARMED: Cell<bool> = const { Cell::new(false) };
    /// Allocations this thread has made since it armed itself.
    static ALLOCATIONS: Cell<usize> = const { Cell::new(0) };
}

/// Count one allocation, if the current thread is measuring.
///
/// `try_with` rather than `with`: a thread in teardown has lost its locals, and
/// an allocator call there must not panic. Both cells are `Cell`s with const
/// initialisers, so touching them neither allocates nor registers a destructor.
fn note_allocation() {
    let _ = ARMED.try_with(|armed| {
        if armed.get() {
            let _ = ALLOCATIONS.try_with(|count| count.set(count.get() + 1));
        }
    });
}

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note_allocation();
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        note_allocation();
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        note_allocation();
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

/// Run `measure` and report how many heap allocations this thread made.
///
/// No lock: another test measuring on another thread has its own counter, so the
/// two cannot see each other's work.
fn allocations_during(measure: impl FnOnce()) -> usize {
    ALLOCATIONS.with(|count| count.set(0));
    ARMED.with(|armed| armed.set(true));
    measure();
    ARMED.with(|armed| armed.set(false));
    ALLOCATIONS.with(Cell::get)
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

    let mut settle_frames = 0usize;
    let mut settle_ticks = 0usize;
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
        // Hold at the edge before release. Held position stays on the drag map;
        // release still has a correction to the resting line, so the measurement
        // covers the settling path as well as held tracking.
        for _ in 0..10 {
            now += FRAME_DT;
            drag.advance(&frame(-40.0, 500.0, now, true));
        }
        drag.end_drag(now);
        while drag.phase() == DragPhase::Settling {
            now += FRAME_DT;
            let output = drag.advance(&frame(-40.0, 500.0, now, false));
            if output.phase == DragPhase::Settling {
                settle_frames += 1;
            }
            settle_ticks += 1;
            assert!(settle_ticks < 600, "the measured settle never finished");
        }
    });

    assert!(
        drag.phase() == DragPhase::Idle,
        "the measured gesture never finished"
    );
    assert!(
        settle_frames > 0,
        "the measurement must cover at least one settling frame, or an allocation \
         added to the settle path would pass unnoticed"
    );
    assert_eq!(
        allocations, 0,
        "the drag frame path allocated {allocations} times"
    );
}

#[test]
fn capped_late_sample_settle_allocates_nothing() {
    let mut drag = DragController::new();
    let release_x = 11.065_912_562_760_492;
    let raw_glide_x = 12.000_1 - release_x;
    let velocity_x = 2000.0 * raw_glide_x / (160.0_f64.powi(2) - raw_glide_x * raw_glide_x).sqrt();
    drag.begin_drag_without_origin(0.0, 0.0, 0.0);
    drag.push_sample(release_x - velocity_x * 0.1, 300.0, 0.0);
    drag.advance(&frame(0.0, 500.0, 0.09, true));
    drag.push_sample(release_x, 500.0, 0.1);
    drag.end_drag(0.1);
    let mut phase = DragPhase::Idle;
    let allocations = allocations_during(|| {
        phase = drag.advance(&frame(release_x, 500.0, 0.11, false)).phase;
    });
    assert_eq!(phase, DragPhase::Settling);
    assert_eq!(allocations, 0, "capped settle target allocated");
}

#[test]
fn an_edge_band_regrab_advances_without_allocating() {
    let mut drag = DragController::new();
    drag.begin_drag(0.0, 0.0, 8.0, 500.0, 0.0);
    let first = drag.advance(&frame(8.0, 500.0, FRAME_DT, true));
    assert_eq!((first.x, first.y), (8.0, 500.0));
    let allocations = allocations_during(|| {
        for step in 0..120 {
            let x = match step % 3 {
                0 => 8.0,
                1 => 0.0,
                _ => 20.0,
            };
            drag.advance(&frame(x, 500.0, (step + 2) as f64 * FRAME_DT, true));
        }
    });
    assert_eq!(
        allocations, 0,
        "edge-band re-grab allocated {allocations} times"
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

/// Building the body plan every frame allocates nothing.
///
/// The plan is built on the paint path, right next to the drag advance that the two
/// tests above already hold to zero. It used to own a `Vec` of contour samples, which
/// is one allocation per frame per pill -- a lock inside the frame and a cost that
/// varies with the allocator's mood, both of which the spring-driven drag rules out.
/// The sample count is a compile-time constant, so the buffer is a fixed array now and
/// this test is what keeps it that way.
#[test]
fn building_the_body_plan_does_not_touch_the_allocator() {
    let rest = pill_transform((1.0, 1.0), WindowContact::NONE.influence());
    // Built through the contact's own influence, not by editing the depths on the
    // rest transform. `pill_transform` reads the depths through `engaged_depths`,
    // which reports zero unless the scales say the shape is deforming, so a
    // hand-edited `depth_x` was discarded and this test measured a lean on an
    // undeformed body -- the dent and the free-axis bulge it exists to protect were
    // never on the path at all. The assertion below is what keeps that true: with
    // the depth applied, the pressed body has to differ from the resting one.
    let contact = WindowContact {
        depth_x: 0.7,
        toward_x: 1,
        ..WindowContact::NONE
    };
    let influence = contact.influence();
    let pressed = PillTransform {
        lean_x: 0.4,
        ..pill_transform((1.0, 1.0), influence)
    };
    let build = |transform| body_plan_for(transform, (40.0, 40.0, 120.0, 32.0), 1.0, 0.2, false);
    // Warm anything lazily initialised outside the measurement.
    let pressed_plan = build(pressed).expect("the pressed plan must exist");
    let rest_plan = build(rest).expect("the resting plan must exist");
    // The pressed body is actually deformed, so the measurement below covers the
    // contour's dent and bulge rather than a rest shape carrying a lean.
    assert!(
        (pressed_plan.width - rest_plan.width).abs() > 1e-6
            || (pressed_plan.height - rest_plan.height).abs() > 1e-6,
        "contact did not deform the body, so the plan was measured at rest"
    );

    let mut sink = 0.0;
    let allocations = allocations_during(|| {
        for _ in 0..200 {
            let Some(plan) = build(pressed) else {
                return;
            };
            // Walk everything a renderer walks, so a lazily built buffer inside the
            // contour would be caught here rather than in production.
            sink += plan.outline.points().len() as f64;
            sink += plan.outline.inset(0.5).bounds().2;
            sink += plan.outline.outset(3.5).bounds().2;
            plan.outline.for_each_segment(|_, _| {});
        }
    });

    assert!(sink > 0.0, "the measurement never exercised the plan");
    assert_eq!(
        allocations, 0,
        "building the body plan allocated {allocations} times"
    );
    // The rig's per-frame advance and its travel sample are on the same path.
    //
    // Settled against one side *first*, then flipped to the other side inside the
    // measurement. Held at `NONE` the whole time, as this did, only the lean spring
    // ever moves and an allocation added to the depth handoff would pass: the handoff
    // is the part that has to pick a new side and start a spring on it.
    let mut rig = BoundaryRig::default();
    let left = WindowContact {
        depth_x: 0.7,
        depth_y: 0.0,
        toward_x: -1,
        toward_y: 0,
    };
    rig.set_target(left);
    for _ in 0..400 {
        rig.advance(200.0, FRAME_DT, false);
    }
    let settled = rig.influence();
    assert!(
        settled.depth_x > 0.6,
        "the fixture needs a settled contact before it switches sides: {settled:?}"
    );
    let allocations = allocations_during(|| {
        for index in 0..200 {
            let step = index as f64;
            // Halfway through, the contact crosses to the opposite side. `needs_frame`
            // reads this as a change even though the depth is unchanged, which is the
            // path a `NONE` target never took.
            if index == 100 {
                rig.set_target(WindowContact {
                    toward_x: 1,
                    ..left
                });
            }
            rig.note_travel(step, step, FRAME_DT);
            rig.advance(200.0, FRAME_DT, false);
        }
    });
    assert_eq!(
        allocations, 0,
        "advancing the boundary rig allocated {allocations} times"
    );
    assert_eq!(
        rig.influence().toward_x,
        1,
        "the side switch never took: the measurement is not exercising the handoff"
    );
}

#[test]
fn resolving_a_contour_ring_adds_no_allocations_over_the_rounded_ring() {
    use rust_pill_shared::{
        RingGesture, RingPaint, RingPaintInput, RingState, LONG_PRESS_DURATION,
        LONG_PRESS_HOLD_DELAY,
    };
    let ring = RingState::new();
    ring.start_locate(RingGesture::default());
    for _ in 0..10 {
        ring.tick(RingGesture::default(), FRAME_DT);
    }
    let transform = PillTransform {
        lean_x: 0.4,
        ..pill_transform(
            (1.0, 1.0),
            WindowContact {
                depth_x: 0.7,
                toward_x: 1,
                ..WindowContact::NONE
            }
            .influence(),
        )
    };
    let body = body_plan_for(transform, (40.0, 40.0, 120.0, 32.0), 1.0, 0.0, false).unwrap();
    let mut input = RingPaintInput {
        ring: &ring,
        static_outline: false,
        dragging: false,
        long_press_active: false,
        long_press_elapsed: 0.0,
        inflate: 0.0,
        wave_phase: 0.0,
        pill_x: 40.0,
        pill_y: 40.0,
        pill_w: 120.0,
        pill_h: 32.0,
        pill_radius: 16.0,
        hold_delay: LONG_PRESS_HOLD_DELAY,
        hold_duration: LONG_PRESS_DURATION,
        body: None,
    };
    assert!(
        RingPaint::resolve(&input).is_some(),
        "fixture needs an active ring"
    );
    let rounded = allocations_during(|| {
        for _ in 0..20 {
            std::hint::black_box(RingPaint::resolve(&input));
        }
    });
    input.body = Some(&body);
    let contour = allocations_during(|| {
        for _ in 0..20 {
            std::hint::black_box(RingPaint::resolve(&input));
        }
    });
    assert!(rounded > 0, "baseline must exercise ring allocations");
    assert_eq!(
        contour, rounded,
        "contour ring allocated {contour} times vs {rounded} for the rounded ring"
    );
}

#[test]
fn warmed_ring_frames_reuse_geometry_buffers() {
    use std::cell::RefCell;

    use rust_pill_shared::{
        paint_ring_frame, paint_ring_frame_on_body, DragTick, FlashTick, HoldTail, PillRect,
        RingGesture, RingHost, RingPaint, RingPaintInput, RingPainter, RingSegment, RingState,
    };

    struct Host {
        ring: RingState,
        press_feedback: rust_pill_shared::PressFeedback,
        points: RefCell<Vec<(f64, f64, f64)>>,
        pulsing: Cell<f64>,
    }

    impl RingHost for Host {
        fn ring(&self) -> &RingState {
            &self.ring
        }
        fn press_feedback(&self) -> &rust_pill_shared::PressFeedback {
            &self.press_feedback
        }
        fn ring_gesture(&self) -> RingGesture {
            RingGesture::default()
        }
        fn reduced_motion(&self) -> bool {
            false
        }
        fn drag_tick(&self) -> DragTick<'_> {
            unreachable!("painting does not tick the drag")
        }
        fn hold_tail(&self) -> HoldTail<'_> {
            unreachable!("painting does not tick the hold")
        }
        fn flash_tick(&self, _: bool) -> FlashTick<'_> {
            unreachable!("painting does not tick the flash")
        }
        fn inflate(&self) -> f64 {
            0.0
        }
        fn ring_points(&self) -> &RefCell<Vec<(f64, f64, f64)>> {
            &self.points
        }
        fn ring_paint(
            &self,
            pill: PillRect,
            radius: f64,
            hold_delay: f64,
            hold_duration: f64,
            body: Option<&rust_pill_shared::boundary::BodyPlan>,
        ) -> Option<RingPaint> {
            let mut plan = RingPaint::resolve(&RingPaintInput {
                ring: &self.ring,
                static_outline: false,
                dragging: false,
                long_press_active: false,
                long_press_elapsed: 0.0,
                inflate: 0.0,
                wave_phase: 0.0,
                pill_x: pill.x,
                pill_y: pill.y,
                pill_w: pill.w,
                pill_h: pill.h,
                pill_radius: radius,
                hold_delay,
                hold_duration,
                body,
            })?;
            plan.pulsing = self.pulsing.get();
            Some(plan)
        }
    }

    #[derive(Default)]
    struct Painter {
        strokes: usize,
        lines: usize,
        panic_on_stroke: bool,
    }
    impl RingPainter for Painter {
        fn set_round_caps(&mut self) {}
        fn begin_stroke(&mut self, _: [f64; 4], _: f64) {
            assert!(!self.panic_on_stroke, "simulated painter failure");
        }
        fn move_to(&mut self, _: f64, _: f64) {}
        fn line_to(&mut self, _: f64, _: f64) {
            self.lines += 1;
        }
        fn stroke(&mut self) {
            self.strokes += 1;
        }
        fn fill_circle(&mut self, _: f64, _: f64, _: f64, _: [f64; 4]) {}
        fn shaded_segments<I: Iterator<Item = RingSegment>>(&mut self, segments: I) {
            self.lines += segments.count();
        }
    }

    let host = Host {
        ring: RingState::new(),
        press_feedback: rust_pill_shared::PressFeedback::new(),
        points: RefCell::new(Vec::new()),
        pulsing: Cell::new(0.0),
    };
    host.ring.start_locate(RingGesture::default());
    for _ in 0..10 {
        host.ring.tick(RingGesture::default(), FRAME_DT);
    }
    let transform = PillTransform {
        lean_x: 0.4,
        ..pill_transform(
            (1.0, 1.0),
            WindowContact {
                depth_x: 0.7,
                toward_x: 1,
                ..WindowContact::NONE
            }
            .influence(),
        )
    };
    let body = body_plan_for(transform, (40.0, 40.0, 120.0, 32.0), 1.0, 0.0, false).unwrap();
    let rect = PillRect::new(40.0, 40.0, 120.0, 32.0);
    let mut painter = Painter::default();
    for attached in [false, true] {
        let draw = |painter: &mut Painter| {
            if attached {
                paint_ring_frame_on_body(painter, &host, rect, &body, (1.0, 1.0, 1.0))
            } else {
                paint_ring_frame(painter, &host, rect, (1.0, 1.0, 1.0))
            }
        };
        assert!(draw(&mut painter));
        host.pulsing.set(0.0);
        let strokes = painter.strokes;
        let baseline = allocations_during(|| {
            for _ in 0..20 {
                std::hint::black_box(draw(&mut painter));
            }
        });
        let baseline_strokes = painter.strokes - strokes;
        assert_eq!(
            baseline, 0,
            "warmed ring frames allocated, attached={attached}"
        );
        for (phase, halo_count) in [(0.1, 1), (0.5, 2), (1.0, 2)] {
            host.pulsing.set(phase);
            let strokes = painter.strokes;
            let pulsing = allocations_during(|| {
                for _ in 0..20 {
                    std::hint::black_box(draw(&mut painter));
                }
            });
            assert_eq!(
                painter.strokes - strokes,
                baseline_strokes + 20 * halo_count,
                "wrong number of halos at {phase}"
            );
            assert!(painter.lines > 0, "the painter must receive geometry");
            assert_eq!(
                pulsing, baseline,
                "halos allocated, attached={attached}, phase={phase}"
            );
        }
        host.pulsing.set(0.0);
    }
    let alternating = allocations_during(|| {
        for _ in 0..20 {
            assert!(paint_ring_frame(&mut painter, &host, rect, (1.0, 1.0, 1.0)));
            assert!(paint_ring_frame_on_body(
                &mut painter,
                &host,
                rect,
                &body,
                (1.0, 1.0, 1.0)
            ));
        }
    });
    assert_eq!(alternating, 0, "alternating ring paths allocated");

    let large = PillRect::new(40.0, 40.0, 240.0, 64.0);
    let small = PillRect::new(40.0, 40.0, 48.0, 6.0);
    assert!(paint_ring_frame(
        &mut painter,
        &host,
        large,
        (1.0, 1.0, 1.0)
    ));
    let resized = allocations_during(|| {
        for _ in 0..20 {
            assert!(paint_ring_frame(
                &mut painter,
                &host,
                small,
                (1.0, 1.0, 1.0)
            ));
            assert!(paint_ring_frame(
                &mut painter,
                &host,
                large,
                (1.0, 1.0, 1.0)
            ));
            assert!(paint_ring_frame_on_body(
                &mut painter,
                &host,
                rect,
                &body,
                (1.0, 1.0, 1.0)
            ));
        }
    });
    assert_eq!(resized, 0, "resized ring paths allocated after growth");

    painter.panic_on_stroke = true;
    let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        paint_ring_frame(&mut painter, &host, rect, (1.0, 1.0, 1.0));
    }));
    assert!(failed.is_err());
    painter.panic_on_stroke = false;
    assert!(paint_ring_frame_on_body(
        &mut painter,
        &host,
        rect,
        &body,
        (1.0, 1.0, 1.0)
    ));
    let recovered = allocations_during(|| {
        assert!(paint_ring_frame(&mut painter, &host, rect, (1.0, 1.0, 1.0)));
    });
    assert_eq!(recovered, 0, "ring buffers did not recover after a panic");
}
