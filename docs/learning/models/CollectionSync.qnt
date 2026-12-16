// Port of the CollectionSync learning model: a stale compare token cannot
// publish, and an applied local revision precedes its acknowledgment.
// `CompareBeforePublish = false` is the deliberately broken control.
module CollectionSync {
  const Writers: Set[str]
  const MaxVersion: int
  const CompareBeforePublish: bool

  var remoteVersion: int
  var readToken: str -> int
  var applied: str -> int
  var acked: str -> int
  var stalePublished: bool

  action init = all {
    remoteVersion' = 1,
    readToken' = Writers.mapBy(_ => 0),
    applied' = Writers.mapBy(_ => 0),
    acked' = Writers.mapBy(_ => 0),
    stalePublished' = false,
  }

  action Read(w: str): bool = all {
    readToken.get(w) != remoteVersion,
    readToken' = readToken.set(w, remoteVersion),
    remoteVersion' = remoteVersion,
    applied' = applied,
    acked' = acked,
    stalePublished' = stalePublished,
  }

  action Publish(w: str): bool = all {
    remoteVersion < MaxVersion,
    readToken.get(w) > 0,
    (not(CompareBeforePublish) or readToken.get(w) == remoteVersion),
    remoteVersion' = remoteVersion + 1,
    readToken' = readToken.set(w, 0),
    stalePublished' = (stalePublished or readToken.get(w) != remoteVersion),
    applied' = applied,
    acked' = acked,
  }

  action Apply(w: str): bool = all {
    readToken.get(w) > applied.get(w),
    applied' = applied.set(w, readToken.get(w)),
    remoteVersion' = remoteVersion,
    readToken' = readToken,
    acked' = acked,
    stalePublished' = stalePublished,
  }

  action Acknowledge(w: str): bool = all {
    applied.get(w) > acked.get(w),
    acked' = acked.set(w, applied.get(w)),
    remoteVersion' = remoteVersion,
    readToken' = readToken,
    applied' = applied,
    stalePublished' = stalePublished,
  }

  action step = {
    nondet w = oneOf(Writers)
    any { Read(w), Publish(w), Apply(w), Acknowledge(w) }
  }

  // `f \in [Writers -> 0..remoteVersion]` in TLA+.
  pure def tokensUpTo(f: str -> int, hi: int): bool =
    f.keys() == Writers and Writers.forall(w => f.get(w).in(0.to(hi)))

  val TypeOK = and {
    remoteVersion.in(1.to(MaxVersion)),
    tokensUpTo(readToken, remoteVersion),
    tokensUpTo(applied, remoteVersion),
    tokensUpTo(acked, remoteVersion),
  }

  val NoStaleWrite = not(stalePublished)

  val AckOnlyApplied = Writers.forall(w => acked.get(w) <= applied.get(w))

  // A and B both read revision 1; A publishes; B publishes from its stale read.
  run racingWriters = init.then(Read("a")).then(Read("b")).then(Publish("a"))
}

module CollectionSyncSafe {
  import CollectionSync(Writers = Set("a", "b"), MaxVersion = 3, CompareBeforePublish = true).*

  run staleWriterIsRejectedTest =
    racingWriters.then(Publish("b")).fail()

  run applyThenAckTest =
    init.then(Read("a")).then(Apply("a")).then(Acknowledge("a"))
      .expect(and { acked.get("a") == 1, AckOnlyApplied })
}

module CollectionSyncBroken {
  import CollectionSync(Writers = Set("a", "b"), MaxVersion = 3, CompareBeforePublish = false).*

  run staleWriterOverwritesTest =
    racingWriters.then(Publish("b")).expect(and { not(NoStaleWrite), remoteVersion == 3 })
}
