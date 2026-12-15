------------------------------ MODULE HttpSend ------------------------------
EXTENDS FiniteSets

CONSTANTS Tabs, Sends, None
ASSUME /\ Tabs # {} /\ Sends # {} /\ Tabs \cap Sends = {}
       /\ None \notin (Tabs \cup Sends)

VARIABLES open, focused, owner, phase, aborted, pending, live, view, contract, history
vars == <<open, focused, owner, phase, aborted, pending, live, view, contract, history>>

PendingPhase == {"buffered", "connecting"}
LivePhase == {"streaming", "testing"}
Phases == {"unused", "done", "retired"} \cup PendingPhase \cup LivePhase

Init ==
    /\ open = Tabs
    /\ focused = None
    /\ owner = [s \in Sends |-> None]
    /\ phase = [s \in Sends |-> "unused"]
    /\ aborted = {}
    /\ pending = [t \in Tabs |-> None]
    /\ live = [t \in Tabs |-> None]
    /\ view = [t \in Tabs |-> None]
    /\ contract = [t \in Tabs |-> None]
    /\ history = {}

Focus(t) ==
    /\ t \in open
    /\ focused' = t
    /\ UNCHANGED <<open, owner, phase, aborted, pending, live, view, contract, history>>

Start(s, mode) ==
    LET t == focused
    IN /\ t \in open
       /\ phase[s] = "unused"
       /\ pending[t] = None
       /\ owner' = [owner EXCEPT ![s] = t]
       /\ phase' = [phase EXCEPT ![s] = mode]
       /\ pending' = [pending EXCEPT ![t] = s]
       /\ aborted' = aborted \cup ({live[t]} \cap Sends)
       /\ live' = [live EXCEPT ![t] = None]
       /\ UNCHANGED <<open, focused, view, contract, history>>

Cancel ==
    LET t == focused
    IN /\ t \in open
       /\ IF pending[t] # None
             THEN /\ pending[t] \notin aborted
                  /\ aborted' = aborted \cup {pending[t]}
                  /\ live' = live
             ELSE /\ live[t] # None
                  /\ aborted' = aborted \cup {live[t]}
                  /\ live' = [live EXCEPT ![t] = None]
       /\ UNCHANGED <<open, focused, owner, phase, pending, view, contract, history>>

Close(t) ==
    /\ t \in open
    /\ open' = open \ {t}
    /\ focused' = IF focused = t THEN None ELSE focused
    /\ aborted' = aborted \cup ({pending[t], live[t]} \cap Sends)
    /\ live' = [live EXCEPT ![t] = None]
    /\ view' = [view EXCEPT ![t] = None]
    /\ contract' = [contract EXCEPT ![t] = None]
    /\ UNCHANGED <<owner, phase, pending, history>>

Skip(s,t) ==
    /\ pending[t] = s
    /\ s \notin aborted
    /\ phase' = [phase EXCEPT ![s] = "retired"]
    /\ pending' = [pending EXCEPT ![t] = None]
    /\ UNCHANGED <<open, focused, owner, aborted, live, view, contract, history>>

BufferDone(s,t) ==
    /\ pending[t] = s
    /\ phase[s] = "buffered"
    /\ s \notin aborted
    /\ t \in open
    /\ phase' = [phase EXCEPT ![s] = "done"]
    /\ pending' = [pending EXCEPT ![t] = None]
    /\ view' = [view EXCEPT ![t] = s]
    /\ contract' = [contract EXCEPT ![t] = None]
    /\ history' = history \cup {s}
    /\ UNCHANGED <<open, focused, owner, aborted, live>>

StreamOpened(s,t) ==
    /\ pending[t] = s
    /\ phase[s] = "connecting"
    /\ s \notin aborted
    /\ t \in open
    /\ phase' = [phase EXCEPT ![s] = "streaming"]
    /\ pending' = [pending EXCEPT ![t] = None]
    /\ live' = [live EXCEPT ![t] = s]
    /\ view' = [view EXCEPT ![t] = None]
    /\ contract' = [contract EXCEPT ![t] = None]
    /\ UNCHANGED <<open, focused, owner, aborted, history>>

StreamTerminal(s,t) ==
    /\ live[t] = s
    /\ phase[s] = "streaming"
    /\ s \notin aborted
    /\ phase' = [phase EXCEPT ![s] = "testing"]
    /\ UNCHANGED <<open, focused, owner, aborted, pending, live, view, contract, history>>

StreamDone(s,t) ==
    /\ live[t] = s
    /\ phase[s] = "testing"
    /\ s \notin aborted
    /\ t \in open
    /\ phase' = [phase EXCEPT ![s] = "done"]
    /\ live' = [live EXCEPT ![t] = None]
    /\ history' = history \cup {s}
    /\ UNCHANGED <<open, focused, owner, aborted, pending, view, contract>>

AbortCleanup(s,t) ==
    /\ owner[s] = t
    /\ s \in aborted
    /\ phase[s] \in (PendingPhase \cup LivePhase)
    /\ phase' = [phase EXCEPT ![s] = "retired"]
    /\ pending' = IF pending[t] = s THEN [pending EXCEPT ![t] = None] ELSE pending
    /\ live' = IF live[t] = s THEN [live EXCEPT ![t] = None] ELSE live
    /\ UNCHANGED <<open, focused, owner, aborted, view, contract, history>>

ContractDone(s,t) ==
    /\ t \in open
    /\ view[t] = s
    /\ contract' = [contract EXCEPT ![t] = s]
    /\ UNCHANGED <<open, focused, owner, phase, aborted, pending, live, view, history>>

Next ==
    \/ \E t \in Tabs : Focus(t) \/ Close(t)
    \/ \E s \in Sends, mode \in PendingPhase : Start(s, mode)
    \/ Cancel
    \/ \E s \in Sends, t \in Tabs :
        Skip(s,t) \/ BufferDone(s,t) \/ StreamOpened(s,t) \/ StreamTerminal(s,t)
        \/ StreamDone(s,t) \/ AbortCleanup(s,t) \/ ContractDone(s,t)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ open \subseteq Tabs
    /\ focused \in (open \cup {None})
    /\ owner \in [Sends -> Tabs \cup {None}]
    /\ phase \in [Sends -> Phases]
    /\ pending \in [Tabs -> Sends \cup {None}]
    /\ live \in [Tabs -> Sends \cup {None}]
    /\ view \in [Tabs -> Sends \cup {None}]
    /\ contract \in [Tabs -> Sends \cup {None}]
    /\ aborted \subseteq Sends
    /\ history \subseteq Sends

SlotOwnership ==
    /\ \A t \in Tabs :
          /\ (pending[t] # None => owner[pending[t]] = t /\ phase[pending[t]] \in PendingPhase)
          /\ (live[t] # None => t \in open /\ owner[live[t]] = t
                                 /\ phase[live[t]] \in LivePhase /\ live[t] \notin aborted)
          /\ (pending[t] = None \/ live[t] = None)
    /\ \A s \in Sends :
          /\ (phase[s] \in PendingPhase => \E t \in Tabs : owner[s] = t /\ pending[t] = s)
          /\ ((phase[s] \in LivePhase /\ s \notin aborted) =>
                \E t \in Tabs : owner[s] = t /\ live[t] = s)
HistoryRespectsAbort ==
    /\ history \cap aborted = {}
    /\ \A s \in history : phase[s] = "done"
NoStaleView ==
    \A t \in Tabs :
        /\ (view[t] # None => t \in open /\ owner[view[t]] = t /\ view[t] \in history)
        /\ (contract[t] # None => contract[t] = view[t])

=============================================================================
