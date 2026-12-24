import { useShallow } from 'zustand/react/shallow';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';

export function useMcpConnectionActions() {
  return useMcpStore(
    useShallow((state) => ({
      setStatus: state.setStatus,
      setCapabilities: state.setCapabilities,
      resetConnectionSession: state.resetConnectionSession,
      appendLog: state.appendLog,
      clearLog: state.clearLog,
      appendStderr: state.appendStderr,
      clearStderr: state.clearStderr,
    }))
  );
}
