-------------------------- MODULE CollectionSync --------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Writers, MaxVersion, CompareBeforePublish
VARIABLES remoteVersion, readToken, applied, acked, stalePublished
vars == <<remoteVersion, readToken, applied, acked, stalePublished>>

Init == /\ remoteVersion = 1
        /\ readToken = [w \in Writers |-> 0]
        /\ applied = [w \in Writers |-> 0]
        /\ acked = [w \in Writers |-> 0]
        /\ stalePublished = FALSE

Read(w) == /\ readToken[w] # remoteVersion
           /\ readToken' = [readToken EXCEPT ![w] = remoteVersion]
           /\ UNCHANGED <<remoteVersion, applied, acked, stalePublished>>

Publish(w) == /\ remoteVersion < MaxVersion
              /\ readToken[w] > 0
              /\ (~CompareBeforePublish \/ readToken[w] = remoteVersion)
              /\ remoteVersion' = remoteVersion + 1
              /\ readToken' = [readToken EXCEPT ![w] = 0]
              /\ stalePublished' = (stalePublished \/ readToken[w] # remoteVersion)
              /\ UNCHANGED <<applied, acked>>

Apply(w) == /\ readToken[w] > applied[w]
            /\ applied' = [applied EXCEPT ![w] = readToken[w]]
            /\ UNCHANGED <<remoteVersion, readToken, acked, stalePublished>>

Acknowledge(w) == /\ applied[w] > acked[w]
                  /\ acked' = [acked EXCEPT ![w] = applied[w]]
                  /\ UNCHANGED <<remoteVersion, readToken, applied, stalePublished>>

Next == \E w \in Writers : Read(w) \/ Publish(w) \/ Apply(w) \/ Acknowledge(w)
Spec == Init /\ [][Next]_vars

TypeOK == /\ remoteVersion \in 1..MaxVersion
          /\ readToken \in [Writers -> 0..remoteVersion]
          /\ applied \in [Writers -> 0..remoteVersion]
          /\ acked \in [Writers -> 0..remoteVersion]
          /\ stalePublished \in BOOLEAN
NoStaleWrite == ~stalePublished
AckOnlyApplied == \A w \in Writers : acked[w] <= applied[w]
=============================================================================
