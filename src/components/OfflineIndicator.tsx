/**
 * @fileoverview Floating toast banner displayed whenever the host loses network
 * connectivity so the user knows catalog/WebSeed checks are operating offline.
 */

import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg border border-amber-500">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>You&apos;re offline — showing your last saved scan. Connect to check for updates.</span>
    </div>
  );
};
