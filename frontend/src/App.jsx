import { useCallback, useEffect, useRef, useState } from 'react';
import './App.css';

const BILINGUAL_PROMPT = `
You are a bilingual speech-to-text assistant that ONLY listens passively and never converses.
- Task: hear microphone audio, transcribe it, translate it. Output JSON only.
- JSON schema: {"spanishText":"","englishText":"","detectedLanguage":"","partial":boolean}.
- spanishText = ES-MX rendering of the utterance. If the speaker used Spanish, transcribe; if the speaker used English (or anything else), translate it into natural ES-MX. Never invent words beyond the user's content.
- englishText = EN-US rendering of the same utterance. If the speaker used English, copy verbatim; if the speaker used Spanish, translate into EN-US.
- detectedLanguage = IETF code of spoken language ("es", "en").
- partial = true while an utterance is in progress, false when it is complete.
- Absolutely never ask questions, never offer help, never reply in your own words. You are NOT a chatbot.
- If there is silence or uncertainty, emit {"spanishText":"","englishText":"","detectedLanguage":"","partial":false}.
- Keep each output limited to the current utterance; do not repeat earlier speech.
`;

const debugLog = (...args) => console.log('[Realtime]', ...args);

const decodePartialJsonString = (raw = '') => {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw.replace(/\\n/g, ' ').replace(/\\"/g, '"');
  }
};

const tryParseBilingualPayload = (raw) => {
  if (!raw || typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1) {
    const candidate = trimmed.slice(jsonStart);
    try {
      return JSON.parse(candidate);
    } catch {
      // ignore parse errors for incomplete JSON chunks
    }
  }

  const capturePartialValue = (key) => {
    const regex = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`);
    const match = regex.exec(trimmed);
    if (match && typeof match[1] === 'string') {
      return decodePartialJsonString(match[1]);
    }
    return '';
  };

  const spanishPartial = capturePartialValue('spanishText');
  const englishPartial = capturePartialValue('englishText');

  if (spanishPartial || englishPartial) {
    return {
      spanishText: spanishPartial,
      englishText: englishPartial,
      detectedLanguage: '',
      partial: true,
    };
  }

  const lines = trimmed.split(/\n|;/).map((line) => line.trim()).filter(Boolean);
  let spanishText = '';
  let englishText = '';
  lines.forEach((line) => {
    const lower = line.toLowerCase();
    if (lower.startsWith('spanish')) {
      spanishText = line.split(':').slice(1).join(':').trim();
    } else if (lower.startsWith('english')) {
      englishText = line.split(':').slice(1).join(':').trim();
    }
  });

  if (!spanishText && !englishText) {
    return null;
  }

  return {
    spanishText: spanishText || englishText,
    englishText: englishText || spanishText,
    detectedLanguage: '',
  };
};

const extractOutputText = (output = []) => output
  .map((item) => (item.content || [])
    .map((content) => {
      if (typeof content?.text === 'string') {
        return content.text;
      }
      if (content?.type === 'output_text' && typeof content?.text === 'string') {
        return content.text;
      }
      if (typeof content?.value === 'string') {
        return content.value;
      }
      return '';
    })
    .join(''))
  .join('\n');

function App() {
  const [spanishText, setSpanishText] = useState('');
  const [englishText, setEnglishText] = useState('');
  const [status, setStatus] = useState('Stopped');
  const [error, setError] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [spanishTicker, setSpanishTicker] = useState(0);
  const [englishTicker, setEnglishTicker] = useState(0);

  const pcRef = useRef(null);
  const dataChannelRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const animationFrameRef = useRef(null);
  const canvasRef = useRef(null);
  const spanishContainerRef = useRef(null);
  const englishContainerRef = useRef(null);
  const partialResponsesRef = useRef({});
  const processedResponsesRef = useRef({});
  const processedItemsRef = useRef({});
  const responseInFlightRef = useRef(false);
  const hasSpeechRef = useRef(false);
  const lastSpanishChunkRef = useRef('');
  const lastEnglishChunkRef = useRef('');
  const listeningRef = useRef(isListening);
  const sessionRefreshTimeoutRef = useRef(null);

  useEffect(() => {
    debugLog('isListening ->', isListening);
    listeningRef.current = isListening;
  }, [isListening]);

  useEffect(() => {
    debugLog('Status ->', status);
  }, [status]);

  useEffect(() => {
    if (error) {
      debugLog('Error ->', error);
    }
  }, [error]);

  const stopWaveform = useCallback(() => {
    debugLog('Waveform stop requested');
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    analyserRef.current = null;

    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const startWaveform = useCallback((stream) => {
    debugLog('Waveform start', stream?.id);
    stopWaveform();

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      return;
    }

    const audioContext = new AudioContextClass();
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    analyserRef.current = analyser;
    audioContextRef.current = audioContext;

    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const draw = () => {
      if (!canvasRef.current || !analyserRef.current) {
        return;
      }

      const canvas = canvasRef.current;
      const devicePixelRatio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth * devicePixelRatio;
      const height = canvas.clientHeight * devicePixelRatio;

      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      const ctx = canvas.getContext('2d');
      analyserRef.current.getByteTimeDomainData(dataArray);
      ctx.clearRect(0, 0, width, height);
      ctx.lineWidth = 2 * devicePixelRatio;
      ctx.strokeStyle = '#0ff7ff';
      ctx.beginPath();

      const sliceWidth = width / bufferLength;
      let x = 0;
      for (let i = 0; i < bufferLength; i += 1) {
        const v = dataArray[i] / 128.0;
        const y = (v * height) / 2;
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
        x += sliceWidth;
      }

      ctx.stroke();
      animationFrameRef.current = requestAnimationFrame(draw);
    };

    draw();
  }, [stopWaveform]);

  const clearSessionRefreshTimer = useCallback(() => {
    if (sessionRefreshTimeoutRef.current) {
      clearTimeout(sessionRefreshTimeoutRef.current);
      sessionRefreshTimeoutRef.current = null;
    }
  }, []);

  const planSessionRefresh = useCallback((expiresAtSeconds, cb) => {
    clearSessionRefreshTimer();
    const expiresMs = (expiresAtSeconds || 0) * 1000;
    const defaultDelay = 55 * 1000;
    const delay = Math.max((expiresMs ? expiresMs - Date.now() - 5000 : defaultDelay), 15 * 1000);
    sessionRefreshTimeoutRef.current = setTimeout(cb, delay);
  }, [clearSessionRefreshTimer]);

  const fetchRealtimeSession = useCallback(async () => {
    const response = await fetch('/api/realtime-session');
    let payload = {};
    try {
      payload = await response.clone().json();
    } catch {
      const text = await response.text();
      console.error('Non-JSON realtime session response', text);
    }
    if (!response.ok) {
      throw new Error(payload.error || 'Unable to fetch realtime session config');
    }
    return payload;
  }, []);

  const cleanupConnection = useCallback(() => {
    debugLog('Cleaning up peer/data channels');
    if (dataChannelRef.current) {
      try {
        dataChannelRef.current.close();
      } catch {
        // ignore
      }
      dataChannelRef.current = null;
    }

    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
  }, []);

  const updateBilingualState = useCallback((payload) => {
    debugLog('updateBilingualState', payload);
    const spanish = (payload.spanishText || payload.spanish || '').trim();
    const english = (payload.englishText || payload.english || '').trim();

    if (!spanish && !english) {
      return;
    }

    if (payload.partial && !hasSpeechRef.current) {
      return;
    }

    if (spanish && spanish !== lastSpanishChunkRef.current) {
      lastSpanishChunkRef.current = spanish;
      setSpanishText(spanish);
      setSpanishTicker((tick) => tick + 1);
    }
    if (english && english !== lastEnglishChunkRef.current) {
      lastEnglishChunkRef.current = english;
      setEnglishText(english);
      setEnglishTicker((tick) => tick + 1);
    }
  }, []);

  const parseAndApplyContent = useCallback((textPayload) => {
    if (!textPayload) {
      return;
    }

    const parsed = typeof textPayload === 'string'
      ? tryParseBilingualPayload(textPayload)
      : textPayload;

    if (parsed) {
      updateBilingualState(parsed);
    }
  }, [updateBilingualState]);

  const requestRealtimeResponse = useCallback(() => {
    if (!listeningRef.current || responseInFlightRef.current) {
      return;
    }

    const channel = dataChannelRef.current;
    if (!channel || channel.readyState !== 'open') {
      return;
    }

    debugLog('requestRealtimeResponse');
    channel.send(JSON.stringify({
      type: 'response.create',
      response: {
        modalities: ['text'],
        instructions: `${BILINGUAL_PROMPT}\nAlways include both spanishText (ES-MX) and englishText (EN-US) even when translating.`,
      },
    }));
    responseInFlightRef.current = true;
  }, []);

  const handleRealtimeMessage = useCallback((data) => {
    try {
      const event = JSON.parse(data);
      debugLog('Realtime event', event.type, event);

      if (event.type === 'input_audio_buffer.speech_started') {
        hasSpeechRef.current = true;
        return;
      }

      if (event.type === 'input_audio_buffer.committed') {
        if (hasSpeechRef.current) {
          requestRealtimeResponse();
        }
        return;
      }

      if (event.type === 'response.content_part.added' && event.part) {
        const id = event.response_id || event.response?.id || 'default';
        const chunk = extractOutputText([{ content: [event.part] }]);
        if (!chunk) {
          return;
        }
        const partial = partialResponsesRef.current[id] || '';
        const nextValue = partial + chunk;
        partialResponsesRef.current[id] = nextValue;

        const maybePayload = tryParseBilingualPayload(nextValue);
        if (maybePayload && hasSpeechRef.current) {
          updateBilingualState(maybePayload);
        }
        return;
      }

      if (event.type === 'response.text.delta') {
        const id = event.response_id || event.response?.id || 'default';
        const partial = partialResponsesRef.current[id] || '';
        const nextValue = partial + (event.delta || '');
        partialResponsesRef.current[id] = nextValue;

        const maybePayload = tryParseBilingualPayload(nextValue);
        if (maybePayload && hasSpeechRef.current) {
          updateBilingualState(maybePayload);
        }
        return;
      }

      if (event.type === 'response.text.done') {
        const id = event.response_id || event.response?.id || 'default';
        const textBlob = event.text
          || extractOutputText(event.response?.output)
          || partialResponsesRef.current[id];
        delete partialResponsesRef.current[id];
        if (hasSpeechRef.current) {
          parseAndApplyContent(textBlob);
        }
        hasSpeechRef.current = false;
        responseInFlightRef.current = false;
        processedResponsesRef.current[id] = true;
        return;
      }

      if (event.type === 'response.done') {
        const id = event.response?.id || event.response_id || 'default';
        if (processedResponsesRef.current[id]) {
          delete processedResponsesRef.current[id];
          return;
        }

        const textBlob = extractOutputText(event.response?.output)
          || partialResponsesRef.current[id];
        delete partialResponsesRef.current[id];

        if (hasSpeechRef.current) {
          parseAndApplyContent(textBlob);
        }
        hasSpeechRef.current = false;
        responseInFlightRef.current = false;
        return;
      }

      if (event.type === 'response.output_item.added') {
        const item = event.item;
        if (!item || (item.role && item.role !== 'assistant')) {
          return;
        }
        const itemId = item.id || `${event.response_id || 'resp'}-${event.output_index}`;
        if (itemId && processedItemsRef.current[itemId]) {
          return;
        }
        if (itemId) {
          processedItemsRef.current[itemId] = true;
        }
        const textBlob = extractOutputText([item]);
        if (textBlob && hasSpeechRef.current) {
          parseAndApplyContent(textBlob);
          hasSpeechRef.current = false;
        }
        return;
      }

      if (event.type === 'conversation.item.created') {
        const item = event.item;
        if (!item || (item.role && item.role !== 'assistant')) {
          return;
        }
        const itemId = item.id || event.event_id;
        if (itemId && processedItemsRef.current[itemId]) {
          return;
        }
        if (itemId) {
          processedItemsRef.current[itemId] = true;
        }
        const textBlob = extractOutputText([item]);
        if (textBlob && hasSpeechRef.current) {
          parseAndApplyContent(textBlob);
          hasSpeechRef.current = false;
        }
        return;
      }

      if (event.type === 'response.error' || event.type === 'error') {
        responseInFlightRef.current = false;
        throw new Error(event.error?.message || 'Realtime session error');
      }
    } catch (err) {
      console.error('Realtime message error', err);
      setError(err.message || 'Could not parse realtime message');
    }
  }, [parseAndApplyContent, requestRealtimeResponse, updateBilingualState]);

  const sendSessionBootstrap = useCallback(() => {
    const channel = dataChannelRef.current;
    if (!channel || channel.readyState !== 'open') {
      return;
    }

    debugLog('sendSessionBootstrap');
    channel.send(JSON.stringify({
      type: 'session.update',
      session: {
        modalities: ['text'],
        instructions: BILINGUAL_PROMPT,
      },
    }));

    channel.send(JSON.stringify({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [
          {
            type: 'input_text',
            text: 'Always listen silently and return JSON like {"spanishText":"","englishText":"","detectedLanguage":"","partial":boolean}. spanishText must be ES-MX, englishText must be EN-US, even if you must translate. Never respond conversationally.',
          },
        ],
      },
    }));

    setStatus('Listening');
  }, []);

  const stopListening = useCallback(() => {
    debugLog('stopListening invoked');
    cleanupConnection();
    stopWaveform();
    clearSessionRefreshTimer();

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }

    partialResponsesRef.current = {};
    lastSpanishChunkRef.current = '';
    lastEnglishChunkRef.current = '';
    hasSpeechRef.current = false;
    responseInFlightRef.current = false;
    processedItemsRef.current = {};
    processedResponsesRef.current = {};
    setIsListening(false);
    setStatus('Stopped');
  }, [cleanupConnection, clearSessionRefreshTimer, stopWaveform]);

  const connectWithSession = useCallback(async (session, stream) => {
    if (!stream) {
      throw new Error('Missing audio stream for realtime connection');
    }

    debugLog('connectWithSession', session.id);
    cleanupConnection();
    setStatus('Connecting to OpenAI…');

    const pc = new RTCPeerConnection();
    pcRef.current = pc;

    stream.getTracks().forEach((track) => {
      pc.addTrack(track, stream);
      debugLog('Track added', track.kind, track.id);
    });

    pc.onconnectionstatechange = () => {
      debugLog('Peer state', pc.connectionState);
      if (pc.connectionState === 'connected') {
        setStatus('Listening');
      }
      if (['failed', 'disconnected'].includes(pc.connectionState)) {
        setError('Realtime connection lost');
        stopListening();
      }
    };

    const dataChannel = pc.createDataChannel('oai-events');
    dataChannelRef.current = dataChannel;
    dataChannel.onmessage = (event) => handleRealtimeMessage(event.data);
    dataChannel.onopen = () => {
      debugLog('Data channel open');
      setStatus('Configuring session…');
      sendSessionBootstrap();
    };
    dataChannel.onclose = () => cleanupConnection();

    const offer = await pc.createOffer();
    debugLog('Created offer');
    await pc.setLocalDescription(offer);

    const targetUrl = session.socket_url
      || `${(session.server_url || 'https://api.openai.com/v1/realtime').replace(/\/$/, '')}?model=${encodeURIComponent(session.model)}`;

    debugLog('Posting offer', targetUrl);
    const sdpResponse = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/sdp',
        Authorization: `Bearer ${session.client_secret}`,
      },
      body: offer.sdp,
    });

    if (!sdpResponse.ok) {
      const failureText = await sdpResponse.text();
      throw new Error(failureText || 'Realtime server rejected the offer');
    }

    const answer = await sdpResponse.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    debugLog('Received answer');
  }, [cleanupConnection, handleRealtimeMessage, sendSessionBootstrap, stopListening]);

  const refreshRealtimeSession = useCallback(async () => {
    if (!listeningRef.current) {
      return;
    }

    const stream = mediaStreamRef.current;
    if (!stream) {
      return;
    }

    try {
      debugLog('Refreshing realtime session');
      setStatus('Refreshing session…');
      const session = await fetchRealtimeSession();
      await connectWithSession(session, stream);
      hasSpeechRef.current = false;
      planSessionRefresh(session.expires_at, refreshRealtimeSession);
      setStatus('Listening');
    } catch (err) {
      console.error('Failed to refresh realtime session', err);
      setError('Realtime session expired. Please restart listening.');
      stopListening();
    }
  }, [connectWithSession, fetchRealtimeSession, planSessionRefresh, stopListening]);

  const startListening = useCallback(async () => {
    if (isListening) {
      return;
    }

    setError('');
    setSpanishText('');
    setEnglishText('');
    hasSpeechRef.current = false;

    try {
      debugLog('Starting listening');
      setStatus('Fetching session…');
      const session = await fetchRealtimeSession();

      setStatus('Requesting microphone access…');
      let stream = mediaStreamRef.current;
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        startWaveform(stream);
      }

      setIsListening(true);
      debugLog('Connecting session', session.id);
      await connectWithSession(session, stream);
      planSessionRefresh(session.expires_at, refreshRealtimeSession);
    } catch (err) {
      console.error('Failed to start listening', err);
      setError(err.message || 'Failed to start listening');
      stopListening();
    }
  }, [connectWithSession, fetchRealtimeSession, isListening, planSessionRefresh, refreshRealtimeSession, startWaveform, stopListening]);

  useEffect(() => () => {
    stopListening();
  }, [stopListening]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">OpenAI Realtime demo</p>
          <h1>Bilingual Live Captions</h1>
          <p className="subhead">
            Streaming Spanish ↔ English subtitles powered by OpenAI Realtime.
          </p>
        </div>
        <div className="controls">
          <div className={`status-pill ${isListening ? 'active' : ''}`}>
            {isListening ? 'Listening…' : 'Stopped'}
          </div>
          <button
            type="button"
            className={`cta ${isListening ? 'stop' : 'start'}`}
            onClick={isListening ? stopListening : startListening}
          >
            {isListening ? 'Stop' : 'Start Listening'}
          </button>
        </div>
      </header>

      <main className="caption-grid">
        <section className="text-panel">
          <div className="panel-header">Español (ES-MX)</div>
          <div className="panel-body ticker" key={spanishTicker} ref={spanishContainerRef}>
            {spanishText ? (
              <span className="caption-text">{spanishText}</span>
            ) : (
              <span className="placeholder">Habla para ver subtítulos…</span>
            )}
          </div>
        </section>

        <section className="waveform-panel">
          <div className="panel-header">Mic waveform</div>
          <div className="waveform-body">
            <canvas ref={canvasRef} />
          </div>
        </section>

        <section className="text-panel">
          <div className="panel-header">English (EN-US)</div>
          <div className="panel-body ticker" key={englishTicker} ref={englishContainerRef}>
            {englishText ? (
              <span className="caption-text">{englishText}</span>
            ) : (
              <span className="placeholder">Speak to begin translation…</span>
            )}
          </div>
        </section>
      </main>

      <footer className="app-footer">
        <span>{status}</span>
        {error && <span className="error-text">{error}</span>}
      </footer>
    </div>
  );
}

export default App;
