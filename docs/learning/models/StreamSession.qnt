// Port of the StreamSession learning model. A superseded stream callback may
// finish, but it must not reach the current view. `FenceStale = false` is the
// deliberately broken control.
module StreamSession {
  const MaxGeneration: int
  const FenceStale: bool

  var generation: int
  var owner: int
  var pending: Set[int]
  var visible: Set[int]
  var staleAccepted: bool

  pure val Generations = 1.to(MaxGeneration)

  action init = all {
    generation' = 0,
    owner' = 0,
    pending' = Set(),
    visible' = Set(),
    staleAccepted' = false,
  }

  action Start = all {
    generation < MaxGeneration,
    generation' = generation + 1,
    owner' = generation + 1,
    visible' = Set(),
    pending' = pending,
    staleAccepted' = staleAccepted,
  }

  action Cancel = all {
    owner != 0,
    owner' = 0,
    visible' = Set(),
    generation' = generation,
    pending' = pending,
    staleAccepted' = staleAccepted,
  }

  action Queue = all {
    owner != 0,
    not(owner.in(pending)),
    pending' = pending.union(Set(owner)),
    generation' = generation,
    owner' = owner,
    visible' = visible,
    staleAccepted' = staleAccepted,
  }

  action Deliver(g: int): bool = all {
    g.in(pending),
    pending' = pending.exclude(Set(g)),
    if (not(FenceStale) or owner == g) all {
      visible' = visible.union(Set(g)),
      staleAccepted' = (staleAccepted or owner != g),
    } else all {
      visible' = visible,
      staleAccepted' = staleAccepted,
    },
    generation' = generation,
    owner' = owner,
  }

  action step = any {
    Start,
    Cancel,
    Queue,
    nondet g = oneOf(Generations)
    Deliver(g),
  }

  val TypeOK = and {
    generation.in(0.to(MaxGeneration)),
    owner.in(0.to(generation)),
    pending.subseteq(1.to(generation)),
    visible.subseteq(1.to(generation)),
  }

  val NoStale = not(staleAccepted)

  val CurrentVisible = if (owner == 0) visible == Set() else visible.subseteq(Set(owner))

  // Start A, queue A's callback, replace A with B, deliver A.
  run supersededCallback = init.then(Start).then(Queue).then(Start).then(Deliver(1))
}

module StreamSessionSafe {
  import StreamSession(MaxGeneration = 3, FenceStale = true).*

  run supersededCallbackIsFencedTest =
    supersededCallback.expect(and { NoStale, CurrentVisible, visible == Set() })
}

module StreamSessionBroken {
  import StreamSession(MaxGeneration = 3, FenceStale = false).*

  run supersededCallbackLeaksTest =
    supersededCallback.expect(and { not(NoStale), not(CurrentVisible), visible == Set(1) })
}
