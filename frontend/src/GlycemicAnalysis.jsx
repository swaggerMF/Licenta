import React, { useMemo } from 'react';
import { detectGlycemicEvents } from './glycemic.js';
import EpisodeExplanation from './EpisodeExplanation.jsx';

// Personal CareLink episode: AI explanation only. These episodes are a test set, so they are
// neither annotated nor stored; the explanation is generated from the loaded data on request.
export default function GlycemicAnalysis({ entries, eventId }) {
  const exists = useMemo(() => detectGlycemicEvents(entries).events.some(e => e.event_id === eventId), [entries, eventId]);
  if (!exists) return <p>Episodul nu mai este disponibil.</p>;
  return <EpisodeExplanation path="/api/glycemic/explain" body={{ entries, event_id: eventId }} resetKey={eventId} />;
}
