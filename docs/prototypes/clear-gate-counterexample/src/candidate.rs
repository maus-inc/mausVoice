//! A deliberately in-memory protocol sketch, not production code.
//! It has no Tauri, disk marker, process-restart or cross-process behavior.

use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    Prepared,
    Running,
    Ready,
    Failed,
    Sealed,
    Complete,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Settlement {
    Unknown,
    Sealed,
    Ready,
    RecoveryRequired,
    Complete,
}

#[derive(Default)]
struct Candidate {
    // Synthetic, unique IDs are provided by tests. They are not a proposed
    // production identity format, persistence scheme or source of entropy.
    operations: HashMap<u64, Phase>,
    owner: Option<u64>,
    writes_blocked: bool,
}

impl Candidate {
    fn prepare(&mut self, id: u64) -> Result<(), &'static str> {
        if self.operations.contains_key(&id) {
            return Err("identity already used");
        }
        if let Some(owner) = self.owner {
            if self.operations.get(&owner) != Some(&Phase::Failed) {
                return Err("clear already owns gate");
            }
        }
        self.operations.insert(id, Phase::Prepared);
        self.owner = Some(id);
        self.writes_blocked = true;
        Ok(())
    }

    fn start(&mut self, id: u64) -> Result<(), &'static str> {
        if self.owner != Some(id) || self.operations.get(&id) != Some(&Phase::Prepared) {
            return Err("stale or already started");
        }
        self.operations.insert(id, Phase::Running);
        Ok(())
    }

    fn finish_native(&mut self, id: u64, succeeded: bool) -> Result<(), &'static str> {
        if self.owner != Some(id) || self.operations.get(&id) != Some(&Phase::Running) {
            return Err("not the running clear");
        }
        self.operations.insert(
            id,
            if succeeded {
                Phase::Ready
            } else {
                Phase::Failed
            },
        );
        Ok(())
    }

    fn settle(&mut self, id: u64) -> Result<Settlement, &'static str> {
        match self.operations.get(&id) {
            Some(Phase::Prepared) if self.owner == Some(id) => {
                self.operations.insert(id, Phase::Sealed);
                self.owner = None;
                // The experiment conservatively leaves writes blocked. A real
                // protocol must reconcile preexisting markers and partial clears.
                Ok(Settlement::Sealed)
            }
            Some(Phase::Running) => Ok(Settlement::Unknown),
            Some(Phase::Ready) => Ok(Settlement::Ready),
            Some(Phase::Failed) => Ok(Settlement::RecoveryRequired),
            Some(Phase::Sealed) => Ok(Settlement::Sealed),
            Some(Phase::Complete) => Ok(Settlement::Complete),
            _ => Err("unknown identity"),
        }
    }

    fn complete(&mut self, id: u64) -> Result<(), &'static str> {
        // A duplicate acknowledged completion is a no-op even if a later
        // clear now owns the gate. It must never release that later clear.
        if self.operations.get(&id) == Some(&Phase::Complete) {
            return Ok(());
        }
        if self.owner != Some(id) || self.operations.get(&id) != Some(&Phase::Ready) {
            return Err("not this clear's readiness");
        }
        self.operations.insert(id, Phase::Complete);
        self.owner = None;
        self.writes_blocked = false;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_wins_before_a_delayed_start_and_remains_terminal() {
        let mut gate = Candidate::default();
        gate.prepare(1).unwrap();
        assert_eq!(gate.settle(1).unwrap(), Settlement::Sealed);
        assert!(gate.start(1).is_err());
        assert!(gate.writes_blocked);
        gate.prepare(2).unwrap();
        gate.start(2).unwrap();
        gate.finish_native(2, true).unwrap();
        gate.complete(2).unwrap();
        assert!(gate.start(1).is_err());
        assert_eq!(gate.settle(1).unwrap(), Settlement::Sealed);
        assert!(!gate.writes_blocked);
    }

    #[test]
    fn running_is_unknown_until_native_work_finishes() {
        let mut gate = Candidate::default();
        gate.prepare(1).unwrap();
        gate.start(1).unwrap();
        assert_eq!(gate.settle(1).unwrap(), Settlement::Unknown);
        assert!(gate.prepare(2).is_err());
        assert!(gate.complete(1).is_err());
        assert!(gate.writes_blocked);
        gate.finish_native(1, true).unwrap();
        assert_eq!(gate.settle(1).unwrap(), Settlement::Ready);
        assert!(gate.writes_blocked);
        gate.complete(1).unwrap();
        assert_eq!(gate.settle(1).unwrap(), Settlement::Complete);
        assert!(!gate.writes_blocked);
    }

    #[test]
    fn failed_old_completion_cannot_release_new_readiness() {
        let mut gate = Candidate::default();
        gate.prepare(1).unwrap();
        gate.start(1).unwrap();
        gate.finish_native(1, false).unwrap();
        assert_eq!(gate.settle(1).unwrap(), Settlement::RecoveryRequired);
        gate.prepare(2).unwrap();
        gate.start(2).unwrap();
        gate.finish_native(2, true).unwrap();
        assert!(gate.complete(1).is_err());
        assert!(gate.writes_blocked);
        assert_eq!(gate.settle(2).unwrap(), Settlement::Ready);
        gate.complete(2).unwrap();
        assert!(!gate.writes_blocked);
    }

    #[test]
    fn racing_settlement_and_start_never_report_a_false_seal() {
        use std::sync::{Arc, Barrier, Mutex};
        use std::thread;

        for _ in 0..64 {
            let gate = Arc::new(Mutex::new(Candidate::default()));
            gate.lock().unwrap().prepare(1).unwrap();
            let barrier = Arc::new(Barrier::new(2));
            let start_gate = Arc::clone(&gate);
            let start_barrier = Arc::clone(&barrier);
            let starter = thread::spawn(move || {
                start_barrier.wait();
                start_gate.lock().unwrap().start(1)
            });
            barrier.wait();
            let settlement = gate.lock().unwrap().settle(1).unwrap();
            let started = starter.join().unwrap();
            match settlement {
                Settlement::Sealed => assert!(started.is_err()),
                Settlement::Unknown => assert!(started.is_ok()),
                unexpected => panic!("unexpected settlement: {unexpected:?}"),
            }
            let mut gate = gate.lock().unwrap();
            assert!(gate.writes_blocked);
            if settlement == Settlement::Unknown {
                gate.finish_native(1, true).unwrap();
                gate.complete(1).unwrap();
            }
        }
    }

    #[test]
    fn unscoped_browser_marker_can_still_be_retired_by_an_old_acknowledgement() {
        let mut gate = Candidate::default();
        gate.prepare(1).unwrap();
        gate.start(1).unwrap();
        gate.finish_native(1, true).unwrap();
        gate.complete(1).unwrap();
        // The first successful native response is held at the transport layer.
        gate.prepare(2).unwrap();
        gate.start(2).unwrap();
        let mut browser_marker_present = true;
        assert!(browser_marker_present);
        // An old frontend that unconditionally removes a shared marker after
        // that response arrives cannot tell it now belongs to operation 2.
        browser_marker_present = false;
        assert!(!browser_marker_present);
        assert!(gate.writes_blocked);
        // Native token isolation did not make the browser marker safe. No
        // actual localStorage, transport or operating-system process is used.
    }

    #[test]
    fn replayed_completed_operation_does_not_release_a_new_owner() {
        let mut gate = Candidate::default();
        gate.prepare(1).unwrap();
        gate.start(1).unwrap();
        gate.finish_native(1, true).unwrap();
        gate.complete(1).unwrap();
        gate.prepare(2).unwrap();
        gate.start(2).unwrap();
        gate.finish_native(2, true).unwrap();
        gate.complete(1).unwrap();
        assert!(gate.writes_blocked);
        assert_eq!(gate.settle(2).unwrap(), Settlement::Ready);
        gate.complete(2).unwrap();
        assert!(!gate.writes_blocked);
        assert!(gate.prepare(1).is_err());
    }
}
