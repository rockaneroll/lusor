package com.lusor.agent;

import java.util.function.Consumer;
import java.util.function.Supplier;

final class BoundedRead {
    private static final class Flight<T> {
        final Consumer<? super T> discard;
        Thread thread;
        T result;
        boolean done;
        boolean orphaned;
        int waiters;
        Flight(Consumer<? super T> discard) { this.discard = discard; }
    }

    private Flight<?> flight;

    synchronized boolean busy() {
        return flight != null && !flight.done;
    }

    String read(long budgetMs, Supplier<String> work) {
        return call(budgetMs, work);
    }

    <T> T call(long budgetMs, Supplier<T> work) {
        if (budgetMs <= 0) return null;
        return run(budgetMs, work, null, false);
    }

    <T> T shared(long budgetMs, Supplier<T> work, Consumer<? super T> discard) {
        if (budgetMs <= 0) return null;
        return run(budgetMs, work, discard, true);
    }

    private <T> T run(long budgetMs, Supplier<T> work, Consumer<? super T> discard, boolean join) {
        Flight<T> f;
        synchronized (this) {
            if (flight != null && !flight.done) {
                if (!join || flight.orphaned) return null;
                @SuppressWarnings("unchecked") Flight<T> cur = (Flight<T>) flight;
                f = cur;
            } else {
                f = start(work, discard);
            }
            f.waiters++;
        }
        boolean interrupted = false;
        try {
            f.thread.join(budgetMs);
        } catch (InterruptedException e) {
            interrupted = true;
            Thread.currentThread().interrupt();
        }
        T r;
        synchronized (this) {
            f.waiters--;
            r = f.result;
            f.result = null;
        }
        if (r == null || !interrupted) return r;
        drop(f.discard, r);
        return null;
    }

    private <T> Flight<T> start(Supplier<T> work, Consumer<? super T> discard) {
        Flight<T> f = new Flight<>(discard);
        f.thread = new Thread(() -> {
            T r = null;
            try { r = work.get(); } catch (Throwable ignored) {}
            synchronized (BoundedRead.this) {
                if (f.waiters > 0) {
                    f.result = r;
                    f.done = true;
                    return;
                }
                f.orphaned = true;
            }
            if (r != null) drop(f.discard, r);
            synchronized (BoundedRead.this) { f.done = true; }
        }, "settle-read");
        f.thread.setDaemon(true);
        f.thread.start();
        flight = f;
        return f;
    }

    private static <T> void drop(Consumer<? super T> discard, T r) {
        if (discard == null) return;
        try { discard.accept(r); } catch (Throwable ignored) {}
    }
}
