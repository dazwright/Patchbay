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
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-[#0E1624] border border-amber-400/50 border-l-4 border-l-amber-400 px-3.5 py-2.5 text-xs font-medium text-amber-100 shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
      <span>
        <strong className="text-amber-200">Offline:</strong> showing your last saved scan. Connect
        to check for updates.
      </span>
    </div>
  );
};
