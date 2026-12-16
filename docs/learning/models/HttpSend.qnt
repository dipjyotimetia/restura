// Port of the HttpSend learning model: tab send-slot ownership, aborted work
// kept out of history, and only the current response visible in a tab.
module HttpSend {
  const Tabs: Set[str]
  const Sends: Set[str]
  const None: str

  assume TabsNonEmpty = Tabs != Set()
  assume SendsNonEmpty = Sends != Set()
  assume Disjoint = Tabs.intersect(Sends) == Set()
  assume NoneIsFresh = not(None.in(Tabs.union(Sends)))

  var open: Set[str]
  var focused: str
  var owner: str -> str
  var phase: str -> str
  var aborted: Set[str]
  var pending: str -> str
  var live: str -> str
  var view: str -> str
  var contract: str -> str
  var history: Set[str]

  pure val PendingPhase = Set("buffered", "connecting")
  pure val LivePhase = Set("streaming", "testing")
  pure val Phases = Set("unused", "done", "retired").union(PendingPhase).union(LivePhase)

  action init = all {
    open' = Tabs,
    focused' = None,
    owner' = Sends.mapBy(_ => None),
    phase' = Sends.mapBy(_ => "unused"),
    aborted' = Set(),
    pending' = Tabs.mapBy(_ => None),
    live' = Tabs.mapBy(_ => None),
    view' = Tabs.mapBy(_ => None),
    contract' = Tabs.mapBy(_ => None),
    history' = Set(),
  }

  action Focus(t: str): bool = all {
    t.in(open),
    focused' = t,
    open' = open, owner' = owner, phase' = phase, aborted' = aborted,
    pending' = pending, live' = live, view' = view, contract' = contract, history' = history,
  }

  action Start(s: str, mode: str): bool = {
    val t = focused
    all {
      t.in(open),
      phase.get(s) == "unused",
      pending.get(t) == None,
      owner' = owner.set(s, t),
      phase' = phase.set(s, mode),
      pending' = pending.set(t, s),
      aborted' = aborted.union(Set(live.get(t)).intersect(Sends)),
      live' = live.set(t, None),
      open' = open, focused' = focused, view' = view, contract' = contract, history' = history,
    }
  }

  action Cancel = {
    val t = focused
    all {
      t.in(open),
      if (pending.get(t) != None) all {
        not(pending.get(t).in(aborted)),
        aborted' = aborted.union(Set(pending.get(t))),
        live' = live,
      } else all {
        live.get(t) != None,
        aborted' = aborted.union(Set(live.get(t))),
        live' = live.set(t, None),
      },
      open' = open, focused' = focused, owner' = owner, phase' = phase,
      pending' = pending, view' = view, contract' = contract, history' = history,
    }
  }

  action Close(t: str): bool = all {
    t.in(open),
    open' = open.exclude(Set(t)),
    focused' = if (focused == t) None else focused,
    aborted' = aborted.union(Set(pending.get(t), live.get(t)).intersect(Sends)),
    live' = live.set(t, None),
    view' = view.set(t, None),
    contract' = contract.set(t, None),
    owner' = owner, phase' = phase, pending' = pending, history' = history,
  }

  action Skip(s: str, t: str): bool = all {
    pending.get(t) == s,
    not(s.in(aborted)),
    phase' = phase.set(s, "retired"),
    pending' = pending.set(t, None),
    open' = open, focused' = focused, owner' = owner, aborted' = aborted,
    live' = live, view' = view, contract' = contract, history' = history,
  }

  action BufferDone(s: str, t: str): bool = all {
    pending.get(t) == s,
    phase.get(s) == "buffered",
    not(s.in(aborted)),
    t.in(open),
    phase' = phase.set(s, "done"),
    pending' = pending.set(t, None),
    view' = view.set(t, s),
    contract' = contract.set(t, None),
    history' = history.union(Set(s)),
    open' = open, focused' = focused, owner' = owner, aborted' = aborted, live' = live,
  }

  action StreamOpened(s: str, t: str): bool = all {
    pending.get(t) == s,
    phase.get(s) == "connecting",
    not(s.in(aborted)),
    t.in(open),
    phase' = phase.set(s, "streaming"),
    pending' = pending.set(t, None),
    live' = live.set(t, s),
    view' = view.set(t, None),
    contract' = contract.set(t, None),
    open' = open, focused' = focused, owner' = owner, aborted' = aborted, history' = history,
  }

  action StreamTerminal(s: str, t: str): bool = all {
    live.get(t) == s,
    phase.get(s) == "streaming",
    not(s.in(aborted)),
    phase' = phase.set(s, "testing"),
    open' = open, focused' = focused, owner' = owner, aborted' = aborted, pending' = pending,
    live' = live, view' = view, contract' = contract, history' = history,
  }

  action StreamDone(s: str, t: str): bool = all {
    live.get(t) == s,
    phase.get(s) == "testing",
    not(s.in(aborted)),
    t.in(open),
    phase' = phase.set(s, "done"),
    live' = live.set(t, None),
    history' = history.union(Set(s)),
    open' = open, focused' = focused, owner' = owner, aborted' = aborted, pending' = pending,
    view' = view, contract' = contract,
  }

  action AbortCleanup(s: str, t: str): bool = all {
    owner.get(s) == t,
    s.in(aborted),
    phase.get(s).in(PendingPhase.union(LivePhase)),
    phase' = phase.set(s, "retired"),
    pending' = if (pending.get(t) == s) pending.set(t, None) else pending,
    live' = if (live.get(t) == s) live.set(t, None) else live,
    open' = open, focused' = focused, owner' = owner, aborted' = aborted,
    view' = view, contract' = contract, history' = history,
  }

  action ContractDone(s: str, t: str): bool = all {
    t.in(open),
    view.get(t) == s,
    contract' = contract.set(t, s),
    open' = open, focused' = focused, owner' = owner, phase' = phase, aborted' = aborted,
    pending' = pending, live' = live, view' = view, history' = history,
  }

  action step = any {
    nondet t = oneOf(Tabs)
    any { Focus(t), Close(t) },
    nondet s = oneOf(Sends)
    nondet mode = oneOf(PendingPhase)
    Start(s, mode),
    Cancel,
    nondet s = oneOf(Sends)
    nondet t = oneOf(Tabs)
    any {
      Skip(s, t), BufferDone(s, t), StreamOpened(s, t), StreamTerminal(s, t),
      StreamDone(s, t), AbortCleanup(s, t), ContractDone(s, t),
    },
  }

  // `f \in [D -> R]` in TLA+.
  pure def isFn(f: str -> str, dom: Set[str], cod: Set[str]): bool =
    f.keys() == dom and dom.forall(x => f.get(x).in(cod))

  val TypeOK = and {
    open.subseteq(Tabs),
    focused.in(open.union(Set(None))),
    isFn(owner, Sends, Tabs.union(Set(None))),
    isFn(phase, Sends, Phases),
    isFn(pending, Tabs, Sends.union(Set(None))),
    isFn(live, Tabs, Sends.union(Set(None))),
    isFn(view, Tabs, Sends.union(Set(None))),
    isFn(contract, Tabs, Sends.union(Set(None))),
    aborted.subseteq(Sends),
    history.subseteq(Sends),
  }

  val SlotOwnership = and {
    Tabs.forall(t => and {
      pending.get(t) != None implies
        (owner.get(pending.get(t)) == t and phase.get(pending.get(t)).in(PendingPhase)),
      live.get(t) != None implies and {
        t.in(open),
        owner.get(live.get(t)) == t,
        phase.get(live.get(t)).in(LivePhase),
        not(live.get(t).in(aborted)),
      },
      pending.get(t) == None or live.get(t) == None,
    }),
    Sends.forall(s => and {
      phase.get(s).in(PendingPhase) implies
        Tabs.exists(t => owner.get(s) == t and pending.get(t) == s),
      (phase.get(s).in(LivePhase) and not(s.in(aborted))) implies
        Tabs.exists(t => owner.get(s) == t and live.get(t) == s),
    }),
  }

  val HistoryRespectsAbort = and {
    history.intersect(aborted) == Set(),
    history.forall(s => phase.get(s) == "done"),
  }

  val NoStaleView = Tabs.forall(t => and {
    view.get(t) != None implies
      (t.in(open) and owner.get(view.get(t)) == t and view.get(t).in(history)),
    contract.get(t) != None implies contract.get(t) == view.get(t),
  })
}

module HttpSendSafe {
  import HttpSend(Tabs = Set("tA", "tB"), Sends = Set("s1", "s2", "s3"), None = "none").*

  // A stale contract reply cannot attach once a newer buffered response is shown.
  run lateContractIsStaleTest =
    init.then(Focus("tA"))
      .then(Start("s1", "buffered")).then(BufferDone("s1", "tA"))
      .then(Start("s2", "buffered")).then(BufferDone("s2", "tA"))
      .expect(view.get("tA") == "s2")
      .then(ContractDone("s1", "tA"))
      .fail()

  // An old stream's cleanup leaves the new stream's slot alone.
  run oldCleanupKeepsNewStreamTest =
    init.then(Focus("tA"))
      .then(Start("s1", "connecting")).then(StreamOpened("s1", "tA"))
      .then(Cancel)
      .then(Start("s2", "connecting")).then(StreamOpened("s2", "tA"))
      .then(AbortCleanup("s1", "tA"))
      .expect(and { live.get("tA") == "s2", SlotOwnership, HistoryRespectsAbort, NoStaleView })

  // Closing a tab aborts its pending send; the late result never reaches history.
  run closeAbortsPendingTest =
    init.then(Focus("tA"))
      .then(Start("s1", "buffered"))
      .then(Close("tA"))
      .expect(and { aborted == Set("s1"), focused == None })
      .then(BufferDone("s1", "tA"))
      .fail()
}
