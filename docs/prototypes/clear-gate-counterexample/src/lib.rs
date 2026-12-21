//! Test-only counterexamples against the actual in-process gate source.
//! This crate is not linked into the product and does not invoke Tauri.
#![allow(dead_code)]

#[path = "../../../../apps/desktop/src-tauri/src/db/local_data_write_gate.rs"]
mod local_data_write_gate;

#[cfg(test)]
mod candidate;

#[cfg(test)]
mod counterexamples {
    use super::local_data_write_gate::{
        begin_local_data_clear, begin_local_data_restore, complete_local_data_clear_with,
        complete_local_data_restore, current_write_generation, lock_local_data_write, TEST_LOCK,
    };
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tokio::sync::oneshot;

    // This test records a limitation, not a desirable contract. Once production
    // introduces operation-specific completion identities, change or retire it.
    #[tokio::test]
    async fn delayed_completion_can_consume_a_later_clear_readiness() {
        let _test_guard = TEST_LOCK.lock().await;
        let first = begin_local_data_clear().await.unwrap();
        first.mark_ready_for_frontend_completion();
        drop(first);

        // Model a completion call whose delivery is delayed until after a retry.
        // The actual API carries no identity with which to associate the call.
        let (deliver, delayed) = oneshot::channel();
        let retired = Arc::new(AtomicBool::new(false));
        let retired_by_first = Arc::clone(&retired);
        let completion = tokio::spawn(async move {
            delayed.await.unwrap();
            complete_local_data_clear_with(|| {
                retired_by_first.store(true, Ordering::SeqCst);
                Ok(())
            })
            .await
        });

        let retry = begin_local_data_clear().await.unwrap();
        retry.mark_ready_for_frontend_completion();
        drop(retry);
        assert!(current_write_generation().is_none());
        deliver.send(()).unwrap();
        completion.await.unwrap().unwrap();

        // The old completion consumed the current ready flag, retired its
        // supplied marker and reopened the native write gate before the
        // hypothetical retry's frontend cleanup was acknowledged.
        assert!(retired.load(Ordering::SeqCst));
        assert!(current_write_generation().is_some());
        drop(lock_local_data_write(None).await.unwrap());
    }

    #[tokio::test]
    async fn delayed_restore_completion_can_consume_another_restores_pending_flag() {
        let _test_guard = TEST_LOCK.lock().await;
        let first = begin_local_data_restore().await.unwrap();
        first.hold_for_frontend();
        complete_local_data_restore().await.unwrap();

        let second = begin_local_data_restore().await.unwrap();
        second.hold_for_frontend();
        assert!(current_write_generation().is_none());
        // Model a delayed duplicate completion belonging to the first restore.
        // This directly calls the gate, not the surrounding backup command.
        complete_local_data_restore().await.unwrap();
        assert!(current_write_generation().is_some());
        drop(lock_local_data_write(None).await.unwrap());
    }

    #[tokio::test]
    async fn delayed_clear_has_no_original_generation_to_reject() {
        let _test_guard = TEST_LOCK.lock().await;
        // Model another request completing while the first clear call has not
        // yet reached this process. No actual user data is touched.
        let retry = begin_local_data_clear().await.unwrap();
        retry.mark_ready_for_frontend_completion();
        drop(retry);
        complete_local_data_clear_with(|| Ok(())).await.unwrap();
        let new_generation = current_write_generation().unwrap();
        let _new_write = lock_local_data_write(Some(new_generation)).await.unwrap();
        drop(_new_write);

        // A delayed clear has no token to identify it as old and is accepted.
        let late = begin_local_data_clear().await.unwrap();
        assert!(current_write_generation().is_none());
        late.mark_ready_for_frontend_completion();
        drop(late);
        complete_local_data_clear_with(|| Ok(())).await.unwrap();
    }
}
