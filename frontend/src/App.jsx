import { useCallback, useEffect, useRef, useState } from 'react';
import './App.css';

const BILINGUAL_PROMPT = `
You are a bilingual speech-to-text assistant that ONLY listens passively and never converses.
- Task: hear microphone audio, transcribe it, translate it. Output JSON only.
- JSON schema: {"spanishText":"","englishText":"","detectedLanguage":"","partial":boolean}.
- spanishText = ES-MX text of what was actually spoken. If source was Spanish, transcribe; if English, translate. Never invent words.
- englishText = EN-US text of the same utterance. If source was English, copy it verbatim; if Spanish, translate.
- detectedLanguage = IETF code of spoken language ("es", "en").
- partial = true while an utterance is in progress, false when it is complete.
- Absolutely never ask questions, never offer help, never reply in your own words. You are NOT a chatbot.
- If there is silence or uncertainty, emit empty strings with partial:false.
- Keep each output limited to the current utterance; do not repeat earlier speech.
`;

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
      // fall through for partial JSON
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

  return null;
};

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
  const hasSpeechRef = useRef(false);
  const lastSpanishChunkRef = useRef('');
  const lastEnglishChunkRef = useRef('');
  const listeningRef = useRef(isListening);
  const sessionRefreshTimeoutRef = useRef(null);

  const debugLog = useCallback((...args) => {
    console.log('[Realtime]', ...args);
  }, []);

  useEffect(() => {
    listeningRef.current = isListening;
    debugLog('isListening changed →', isListening);
  }, [debugLog, isListening]);

  useEffect(() => {
    debugLog('Status changed →', status);
  }, [debugLog, status]);

  useEffect(() => {
    if (error) {
      debugLog('Error state updated →', error);
    }
  }, [debugLog, error]);

  const scrollToBottom = useCallback((ref) => {
    const el = ref.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    scrollToBottom(spanishContainerRef);
    if (spanishText) {
      debugLog('Spanish buffer updated', spanishText);
    }
  }, [debugLog, spanishText, scrollToBottom]);

  useEffect(() => {
    scrollToBottom(englishContainerRef);
    if (englishText) {
      debugLog('English buffer updated', englishText);
    }
  }, [debugLog, englishText, scrollToBottom]);

  const stopWaveform = useCallback(() => {
    debugLog('Stopping waveform');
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
  }, [debugLog]);

  const startWaveform = useCallback((stream) => {
    debugLog('Starting waveform');
    stopWaveform();

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      debugLog('AudioContext unsupported');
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
  }, [debugLog, stopWaveform]);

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
    const delay = Math.max(
      (expiresMs ? expiresMs - Date.now() - 5000 : defaultDelay),
      15 * 1000,
    );
    sessionRefreshTimeoutRef.current = setTimeout(cb, delay);
  }, [clearSessionRefreshTimer]);

  const fetchRealtimeSession = useCallback(async () => {
    const response = await fetch('/api/realtime-session');
    let payload = {};
    try {
      payload = await response.clone().json();
    } catch {
      // ignore parse errors
    }
    if (!response.ok) {
      throw new Error(payload.error || 'Unable to fetch realtime session config');
    }
    debugLog('Session payload received', payload);
    return payload;
  }, [debugLog]);

  const cleanupConnection = useCallback(() => {
    debugLog('Cleaning up peer/data channel');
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
  }, [debugLog]);

  const connectWithSession = useCallback(async (session, stream, onMessage) => {
    if (!stream) {
      throw new Error('Missing audio stream for realtime connection');
    }

    cleanupConnection();
    setStatus('Connecting to OpenAI…');

    const pc = new RTCPeerConnection();
    pcRef.current = pc;

    stream.getTracks().forEach((track) => {
      pc.addTrack(track, stream);
      debugLog('Track added to connection', track.kind, track.id);
    });

    pc.onconnectionstatechange = () => {
      debugLog('Peer connection state', pc.connectionState);
      if (pc.connectionState === 'connected') {
        setStatus('Listening');
      }
      if (['failed', 'disconnected'].includes(pc.connectionState)) {
        setError('Realtime connection lost');
        stopListening();
      }
    };

    pc.oniceconnectionstatechange = () => {
      debugLog('ICE connection state', pc.iceConnectionState);
    };

    pc.onicecandidate = (event) => {
      debugLog('ICE candidate', event.candidate?.type || null);
    };

    const dataChannel = pc.createDataChannel('oai-events');
    dataChannelRef.current = dataChannel;
    dataChannel.onmessage = (event) => onMessage(event.data);
    dataChannel.onopen = () => {
      debugLog('Data channel open');
      setStatus('Configuring session…');
      sendSessionBootstrap();
    };
    dataChannel.onclose = () => debugLog('Data channel closed');
    dataChannel.onerror = (event) => debugLog('Data channel error', event);

    const offer = await pc.createOffer();
    debugLog('Created SDP offer');
    await pc.setLocalDescription(offer);
    debugLog('Set local description');

    const targetUrl = session.socket_url
      || `${(session.server_url || 'https://api.openai.com/v1/realtime').replace(/\/$/, '')}?model=${encodeURIComponent(session.model)}`;
    debugLog('Posting offer to', targetUrl);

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
      debugLog('Realtime offer failed', failureText);
      throw new Error(failureText || 'Realtime server rejected the offer');
    }

    const answer = await sdpResponse.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    debugLog('Set remote description; awaiting connection');
    setStatus('Listening');
  }, [cleanupConnection, debugLog]);

  const stopListening = useCallback(() => {
    debugLog('stopListening() invoked');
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
    setIsListening(false);
    setStatus('Stopped');
  }, [cleanupConnection, clearSessionRefreshTimer, debugLog, stopWaveform]);

  const updateBilingualState = useCallback((payload) => {
    if (!payload) {
      return;
    }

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
