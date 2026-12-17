import React from 'react';
import { AlertTriangle, MapPinned } from 'lucide-react';

interface MapUnavailableStateProps {
  title: string;
  message: string;
}

export const MapUnavailableState: React.FC<MapUnavailableStateProps> = ({ title, message }) => (
  <div className="flex h-full w-full items-center justify-center bg-slate-50 p-6">
    <div className="max-w-md rounded-lg border border-red-200 bg-white px-5 py-4 text-left shadow-sm">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-md bg-red-50 p-2 text-red-700">
          <AlertTriangle className="h-4 w-4" />
        </div>
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <MapPinned className="h-4 w-4 text-slate-500" />
            {title}
          </div>
          <p className="mt-1.5 text-xs leading-5 text-slate-600">{message}</p>
        </div>
      </div>
    </div>
  </div>
);
