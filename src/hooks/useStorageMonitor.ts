/**
 * Hook for monitoring IndexedDB (Dexie) storage usage and providing alerts
 */

import { useCallback, useEffect, useState } from 'react';
import { getDexieStorageStats } from '@/lib/shared/dexie-storage';

interface StorageStatus {
  used: number;
  available: number;
  percentage: number;
  totalRecords: number;
  level: 'ok' | 'warning' | 'critical';
  message?: string;
}

interface UseStorageMonitorOptions {
  warningThreshold?: number; // Percentage (default: 70)
  criticalThreshold?: number; // Percentage (default: 90)
  pollInterval?: number; // Check interval in ms (default: 30000)
}

export function useStorageMonitor(options: UseStorageMonitorOptions = {}) {
  const { warningThreshold = 70, criticalThreshold = 90, pollInterval = 30000 } = options;

  const [status, setStatus] = useState<StorageStatus>({
    used: 0,
    available: 0,
    percentage: 0,
    totalRecords: 0,
    level: 'ok',
  });

  const checkStorage = useCallback(async () => {
    try {
      const stats = await getDexieStorageStats();

      // Estimate available space (IndexedDB typically allows much more than localStorage)
      // Use browser storage estimate if available
      let availableBytes = 100 * 1024 * 1024; // Default 100MB estimate
      if ('storage' in navigator && 'estimate' in navigator.storage) {
        const estimate = await navigator.storage.estimate();
        if (estimate.quota) {
          availableBytes = estimate.quota;
        }
      }

      const percentage = (stats.estimatedSize / availableBytes) * 100;

      let level: StorageStatus['level'] = 'ok';
      let message: string | undefined;

      if (percentage >= criticalThreshold) {
        level = 'critical';
        message = `Storage is almost full (${percentage.toFixed(1)}%). Consider clearing old history or exporting data.`;
      } else if (percentage >= warningThreshold) {
        level = 'warning';
        message = `Storage usage is high (${percentage.toFixed(1)}%).`;
      }

      setStatus({
        used: stats.estimatedSize,
        available: availableBytes,
        percentage: Math.round(percentage * 100) / 100,
        totalRecords: stats.totalRecords,
        level,
        message,
      });

      return { used: stats.estimatedSize, available: availableBytes, percentage, level, message };
    } catch (error) {
      console.error('Failed to check storage:', error);
      return { used: 0, available: 0, percentage: 0, level: 'ok' as const, message: undefined };
    }
  }, [criticalThreshold, warningThreshold]);

  // Initial check
  useEffect(() => {
    checkStorage();
  }, [checkStorage]);

  // Periodic monitoring
  useEffect(() => {
    const interval = setInterval(() => {
      checkStorage();
    }, pollInterval);

    return () => clearInterval(interval);
  }, [checkStorage, pollInterval]);

  return { status, checkStorage };
}
