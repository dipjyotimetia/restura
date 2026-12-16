// Port of the AgentRun learning model: approval and budget precede dispatch,
// and cancellation blocks a later dispatch.
module AgentRun {
  const Budget: int

  type Phase = str
  pure val Phases = Set("idle", "waiting", "ready", "active", "cancelled")

  var phase: Phase
  var spent: int
  var approved: bool
  var dispatches: int
  var unapproved: bool

  action init = all {
    phase' = "idle",
    spent' = 0,
    approved' = false,
    dispatches' = 0,
    unapproved' = false,
  }

  action Ask = all {
    phase == "idle",
    spent < Budget,
    phase' = "waiting",
    spent' = spent,
    approved' = approved,
    dispatches' = dispatches,
    unapproved' = unapproved,
  }

  action Approve = all {
    phase == "waiting",
    phase' = "ready",
    approved' = true,
    spent' = spent,
    dispatches' = dispatches,
    unapproved' = unapproved,
  }

  action Dispatch = all {
    phase == "ready",
    approved,
    spent < Budget,
    phase' = "active",
    spent' = spent + 1,
    dispatches' = dispatches + 1,
    unapproved' = (unapproved or not(approved)),
    approved' = false,
  }

  action Finish = all {
    phase == "active",
    phase' = "idle",
    spent' = spent,
    approved' = approved,
    dispatches' = dispatches,
    unapproved' = unapproved,
  }

  action Cancel = all {
    phase != "cancelled",
    phase' = "cancelled",
    approved' = false,
    spent' = spent,
    dispatches' = dispatches,
    unapproved' = unapproved,
  }

  action step = any { Ask, Approve, Dispatch, Finish, Cancel }

  // TLA+ wrote `spent \in Nat`; integers in this model are never negative.
  val TypeOK = and {
    phase.in(Phases),
    spent >= 0,
    dispatches >= 0,
  }

  val Safe = and {
    spent <= Budget,
    dispatches == spent,
    not(unapproved),
    (phase == "cancelled" implies not(approved)),
  }
}

module AgentRunSafe {
  import AgentRun(Budget = 2).*

  run budgetStopsThirdAskTest =
    init.then(Ask).then(Approve).then(Dispatch).then(Finish)
      .then(Ask).then(Approve).then(Dispatch).then(Finish)
      .expect(and { spent == Budget, Safe })
      .then(Ask)
      .fail()

  run cancelBlocksDispatchTest =
    init.then(Ask).then(Approve).then(Cancel)
      .expect(and { phase == "cancelled", not(approved) })
      .then(Dispatch)
      .fail()
}
