import { withTimeout } from '../lib/asyncTimeout';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Send, Loader2, User2, ChevronDown, ChevronUp, Lightbulb } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { announceAssignmentCompleted } from '../lib/assignmentSignal';
import { findPersistedNurseReply, runRecoverableNurseTurn } from '../lib/nurseTurnRecovery';
import { useNurseTurnScope } from '../hooks/useNurseTurnScope';
import { resolveAssignmentRoom } from '../lib/assignmentBaseline';
import { resolvePatientChatConfig, type PatientChatRoomConfig } from '../../supabase/functions/_shared/patient-chat-config';
import { supportsCaregiverReplies } from '../../supabase/functions/_shared/patient-chat-speaker';
import { useNavigate } from 'react-router-dom';
import { savedCompletedAtFrom } from '../lib/completionTimestamp';
import { generateInitialPrompt } from '../lib/openai';
import { emrApi } from '../features/emr/lib/api';
import type { ImagingStudy, LabResult, MedicalOrder, Patient, VitalSigns } from '../features/emr/lib/types';
import { CaseActionBar } from './CaseActionBar';
import { isNearBottom, prefersReducedMotion, scrollTranscriptToBottom } from './chatLayout';
import {
  getCompletionHintLabel,
  parseCompletionHints,
  parseCompletionHintViews,
  recordCompletionHintView,
  type CompletionHintKey,
  type CompletionHints,
  type CompletionHintViews,
} from '../lib/completionHints';
import {
  buildTimelineEntries,
  type AssignmentTimelineRow,
  type ChatMessage,
} from './chatTimeline';
import {
  bedsideDisplayText,
  getBedsideSpeakerLabel,
  readBedsideMessage,
  toBedsideTranscript,
  type BedsideTranscriptMessage,
} from './bedsideSpeaker';

type BedsidePatientMessage = BedsideTranscriptMessage;

type BedsideConfig = {
  exam: string | null;
  patientChatEnabled: boolean;
  patientChatConfigured: boolean;
  patientChatPrompt: string | null;
  disableReason: string | null;
  speaker: 'patient' | 'caregiver';
};

const ASSISTANT_RESPONSE_DELAY = {
  min: 600,
  max: 1800
};

interface ChatFunctionResponse {
  message: string;
  chatMessage: ChatMessage;
}

const getMessageKey = (message: ChatMessage) => {
  if (message.id !== null && message.id !== undefined) {
    return String(message.id);
  }
  return `${message.assignment_id}-${message.created_at}`;
};

const getTimelineTimestampLabel = (timestamp: string) => {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const asString = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value) && value.length) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : JSON.stringify(item)))
      .filter(Boolean)
      .join('\n');
  }
  if (value && typeof value === 'object') return JSON.stringify(value, null, 2);
  return null;
};

const getPatientChatErrorSuffix = async (error: unknown): Promise<string> => {
  const errorRecord = asRecord(error);
  const context = errorRecord?.context;
  if (!(context instanceof Response)) return '';

  try {
    const response = asRecord(await context.json());
    const requestId = typeof response?.requestId === 'string'
      ? response.requestId.trim().slice(0, 8)
      : '';
    const category = typeof response?.category === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(response.category)
      ? response.category.replace(/[_-]+/g, ' ')
      : '';
    const details = [
      requestId ? `Request ${requestId}` : '',
      category ? `Category: ${category}` : '',
    ].filter(Boolean);

    return details.length ? ` (${details.join(' · ')})` : '';
  } catch {
    return '';
  }
};

type BedsideRoom = PatientChatRoomConfig & {
  bedside_hint?: string | null;
  completion_hint?: string | null;
};

const parseBedsideConfig = (room: BedsideRoom): BedsideConfig => {
  // Resolve the same pinned speaker, prompt and participation flag as patient-chat.
  const config = resolvePatientChatConfig(room);
  let parsed = room.emr_context;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { parsed = null; }
  }
  const context = asRecord(parsed);
  const bedside = asRecord(context?.bedside);
  const packaged = asRecord(asRecord(context?.package)?.bedside);
  const chat = asRecord(context?.patientChat);
  return {
    exam: asString(packaged?.exam ?? bedside?.exam),
    patientChatEnabled: config.enabled,
    patientChatConfigured: Boolean(config.prompt || room.patient_conversation_enabled === false ||
      chat?.enabled === false || bedside?.patientChatEnabled === false ||
      room.patient_participation_reason || chat?.disableReason || bedside?.disableReason),
    patientChatPrompt: config.prompt || null,
    disableReason: config.enabled ? null : config.reason,
    speaker: config.speaker,
  };
};

interface ChatInterfaceProps {
  assignmentId: string;
  roomNumber: string;
  roomId?: number;
  scenarioBaseline?: unknown;
  assignmentStatus?: string;
  /** Opens the consultant portal; rendered in the grouped case action bar. */
  onOpenConsult?: () => void;
  /** Receives the EMR patient this component already loads, for the case banner. */
  onPatientLoaded?: (patient: Patient | null) => void;
}

export function ChatInterface(props: ChatInterfaceProps) {
  // Never let a draft or a late bedside response from another attempt enter this conversation.
  return <AssignmentChat key={props.assignmentId} {...props} />;
}

function AssignmentChat({ assignmentId, roomNumber, roomId, scenarioBaseline, assignmentStatus, onOpenConsult, onPatientLoaded }: ChatInterfaceProps) {
  const navigate = useNavigate();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [nurseHistory, setNurseHistory] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [input, setInput] = useState('');
  const [nurseReplyError, setNurseReplyError] = useState<{ assignmentId: string; message: string } | null>(null);
  const [retryNurseTurn, setRetryNurseTurn] = useState<{ assignmentId: string; message: string; saved: boolean; studentMessageId?: string } | null>(null);
  const { capture: captureNurseScope, isCurrent: isNurseScopeCurrent } = useNurseTurnScope(assignmentId);
  const [isLoading, setIsLoading] = useState(false);
  useEffect(() => {
    setNurseReplyError(null);
    setRetryNurseTurn(null);
    setInput('');
    setIsLoading(false);
  }, [assignmentId]);
  const [isCompleting, setIsCompleting] = useState(false);
  const [observedStatus, setStatus] = useState(assignmentStatus);
  const status = assignmentStatus === 'completed' ? 'completed' : observedStatus;
  const reviewing = status === 'completed';
  const reviewingRef = useRef(reviewing);
  reviewingRef.current = reviewing;
  const [isAssistantTyping, setIsAssistantTyping] = useState(false);
  const [patientLink, setPatientLink] = useState<{ patientId: string; roomId?: number } | null>(null);
  const [isLoadingPatient, setIsLoadingPatient] = useState(false);
  const [showCompletionConfirm, setShowCompletionConfirm] = useState(false);
  const [bedsideHint, setBedsideHint] = useState<string | null>(null);
  const [bedsideConfig, setBedsideConfig] = useState<BedsideConfig>({
    exam: null,
    patientChatEnabled: false,
    patientChatConfigured: false,
    patientChatPrompt: null,
    disableReason: null,
    speaker: 'patient',
  });
  const [completionHints, setCompletionHints] = useState<CompletionHints>({
    assessmentHint: '',
    diagnosisDifferentiatorHint: '',
    planHint: '',
  });
  const [showBedsideHint, setShowBedsideHint] = useState(false);
  const [bedsideMessages, setBedsideMessages] = useState<BedsidePatientMessage[]>([]);
  const [bedsideInput, setBedsideInput] = useState('');
  const [isPatientReplying, setIsPatientReplying] = useState(false);
  const [historyState, setHistoryState] = useState<'loading' | 'failed' | 'ready'>('loading');
  const [historySource, setHistorySource] = useState<BedsideConfig | null>(null);
  const [chartRetry, setChartRetry] = useState(0);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [bedsideError, setBedsideError] = useState<string | null>(null);
  const pendingQuestion = useRef<{ question: string; id: string } | null>(null);
  const sendingQuestion = useRef(false);

  const [showQualtrics, setShowQualtrics] = useState(false);
  const [refreshAfterQualtrics, setRefreshAfterQualtrics] = useState(false);
  const [progressNoteDraft, setProgressNoteDraft] = useState('');
  const [isSavingProgressNote, setIsSavingProgressNote] = useState(false);
  const [completionHintViews, setCompletionHintViews] = useState<CompletionHintViews>({});
  const [expandedCompletionHints, setExpandedCompletionHints] = useState<Partial<Record<CompletionHintKey, boolean>>>({});
  const [assignmentTimeline, setAssignmentTimeline] = useState<AssignmentTimelineRow | null>(null);
  const [orders, setOrders] = useState<MedicalOrder[]>([]);
  const [labs, setLabs] = useState<LabResult[]>([]);
  const [vitals, setVitals] = useState<VitalSigns[]>([]);
  const [imagingStudies, setImagingStudies] = useState<ImagingStudy[]>([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const wasNearBottomRef = useRef(true);
  const onPatientLoadedRef = useRef(onPatientLoaded);
  onPatientLoadedRef.current = onPatientLoaded;
  const initializingRef = useRef(false);
  const initializedRef = useRef(false);
  const subscriptionRef = useRef<{ unsubscribe: () => void } | null>(null);
  const timelineSubscriptionRef = useRef<{ unsubscribe: () => void } | null>(null);
  const messageIdsRef = useRef<Set<string>>(new Set());
  const pendingAssistantMessagesRef = useRef<Set<string>>(new Set());
  const messageTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const messagesRef = useRef<ChatMessage[]>([]);
  const timelineEntries = buildTimelineEntries(
    messages,
    orders,
    labs,
    vitals,
    imagingStudies,
    assignmentTimeline,
  );

  // Scroll only the transcript region. scrollIntoView also scrolled the page
  // (and the composer) out of view on mobile.
  const scrollToBottom = () => {
    scrollTranscriptToBottom(transcriptRef.current, prefersReducedMotion() ? 'auto' : 'smooth');
  };

  const queueMessageForDisplay = useCallback(
    (message: ChatMessage, options: { simulateDelay?: boolean } = {}) => {
      const messageScope = captureNurseScope();
      if (!isNurseScopeCurrent(messageScope) || message.assignment_id !== assignmentId) return;
      const messageKey = getMessageKey(message);

      if (
        messageIdsRef.current.has(messageKey) ||
        messageTimeoutsRef.current.has(messageKey)
      ) {
        return;
      }

      const addMessageToState = () => {
        if (!isNurseScopeCurrent(messageScope)) return;
        messageTimeoutsRef.current.delete(messageKey);
        messageIdsRef.current.add(messageKey);
        setMessages(prev => {
          if (!isNurseScopeCurrent(messageScope)) return prev;
          if (prev.some(existing => getMessageKey(existing) === messageKey)) {
            return prev;
          }

          const nextMessages = [...prev, message];
          nextMessages.sort(
            (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
          );
          messagesRef.current = nextMessages;
          return nextMessages;
        });

        if (
          pendingAssistantMessagesRef.current.delete(messageKey) &&
          pendingAssistantMessagesRef.current.size === 0
        ) {
          setIsAssistantTyping(false);
        }
      };

      const shouldSimulateDelay =
        message.role === 'assistant' && options.simulateDelay !== false;

      if (shouldSimulateDelay) {
        pendingAssistantMessagesRef.current.add(messageKey);
        setIsAssistantTyping(true);

        const delay =
          Math.floor(
            Math.random() *
              (ASSISTANT_RESPONSE_DELAY.max - ASSISTANT_RESPONSE_DELAY.min + 1)
          ) + ASSISTANT_RESPONSE_DELAY.min;

        const timeoutId = setTimeout(() => {
          addMessageToState();
        }, delay);

        messageTimeoutsRef.current.set(messageKey, timeoutId);
        return;
      }

      addMessageToState();
    },
    [assignmentId, captureNurseScope, isNurseScopeCurrent]
  );

  const fetchMessages = useCallback(async () => {
    if (!assignmentId) return;

    setNurseHistory('loading');
    try {
      const { data, error } = await withTimeout(
        supabase.from('chat_messages')
          .select('*')
          .eq('assignment_id', assignmentId)
          .order('created_at', { ascending: true }),
        'Nurse conversation',
      );
      if (error || !data) throw error ?? new Error('Missing nurse conversation');
      setNurseHistory('ready');
      if (data.length > 0) {
        console.log(`Found ${data.length} messages`);
        setMessages(data);
        messagesRef.current = data;
        messageIdsRef.current = new Set(data.map(message => getMessageKey(message)));
        messageTimeoutsRef.current.forEach(timeoutId => {
          clearTimeout(timeoutId);
        });
        messageTimeoutsRef.current.clear();
        pendingAssistantMessagesRef.current.clear();
        setIsAssistantTyping(false);
      } else {
        console.log('No messages found');
        messagesRef.current = [];
      }
    } catch (error) {
      setNurseHistory('failed');
      console.error('Error fetching messages:', error);
    }
  }, [assignmentId]);



  const loadTimelineData = useCallback(
    async (patientId?: string | null) => {
      if (!assignmentId) return;

      try {
        const assignmentPromise = supabase
          .from('student_room_assignments')
          .select('status, student_progress_note, completed_at, completion_hint_views')
          .eq('id', assignmentId)
          .maybeSingle();

        const [assignmentResult, nextOrders, nextLabs, nextVitals, nextImaging] = await Promise.all([
          assignmentPromise,
          patientId ? emrApi.listOrders(patientId, assignmentId, roomId ?? null) : Promise.resolve([]),
          patientId ? emrApi.listLabResults(patientId, assignmentId, roomId ?? null) : Promise.resolve([]),
          patientId ? emrApi.listVitals(patientId, assignmentId, roomId ?? null) : Promise.resolve([]),
          patientId ? emrApi.listImagingStudies(patientId, assignmentId, roomId ?? null) : Promise.resolve([]),
        ]);

        if (assignmentResult.error) {
          throw assignmentResult.error;
        }

        setAssignmentTimeline((assignmentResult.data ?? null) as AssignmentTimelineRow | null);
        setCompletionHintViews(parseCompletionHintViews(assignmentResult.data?.completion_hint_views ?? {}));
        const nextStatus = assignmentResult.data?.status ?? assignmentStatus;
        setStatus(previous => previous === 'completed' ? previous : nextStatus);
        setOrders(nextOrders);
        setLabs(nextLabs);
        setVitals(nextVitals);
        setImagingStudies(nextImaging);
      } catch (error) {
        console.error('Error loading assignment timeline', error);
      }
    },
    [assignmentId, assignmentStatus, roomId],
  );

  useEffect(() => {
    scrollToBottom();
  }, [timelineEntries.length]);

  // When the transcript shrinks (on-screen keyboard, banner wrap, rotation),
  // keep the latest message in view if the learner was already at the bottom.
  useEffect(() => {
    const container = transcriptRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (wasNearBottomRef.current) scrollTranscriptToBottom(container, 'auto');
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isAssistantTyping) {
      scrollToBottom();
    }
  }, [isAssistantTyping]);

  useEffect(() => {
    const timeouts = messageTimeoutsRef.current;
    const pendingMessages = pendingAssistantMessagesRef.current;
    setIsAssistantTyping(false);

    return () => {
      timeouts.forEach(timeoutId => {
        clearTimeout(timeoutId);
      });
      timeouts.clear();
      pendingMessages.clear();
    };
  }, [assignmentId]);

  useEffect(() => {
    let isActive = true;

    setHistorySource(null);
    if (!roomId) {
      setHistoryState('ready');
      setPatientLink(null);
      setIsLoadingPatient(false);
      onPatientLoadedRef.current?.(null);
      return;
    }

    setIsLoadingPatient(true);
    setHistoryState('loading');
    void (async () => {
      const { data, error } = await withTimeout(
        supabase.from('rooms')
          .select('bedside_hint, completion_hint, emr_context, patient_conversation_enabled, patient_conversation_prompt, patient_participation_reason, patient_speaker_type')
          .eq('id', roomId)
          .maybeSingle(),
        'Bedside configuration',
      );
      if (!isActive) return;
      const pinnedRoom: BedsideRoom = resolveAssignmentRoom(asRecord(data) ?? {}, scenarioBaseline);
      const config = parseBedsideConfig(pinnedRoom);
      if (error && !config.patientChatConfigured && !reviewing) throw error;
      setBedsideHint(pinnedRoom.bedside_hint ?? null);
      setBedsideConfig(config);
      setCompletionHints(parseCompletionHints(pinnedRoom.completion_hint ?? null));

      // Completed conversations belong to the assignment, even after a chart is detached.
      if (reviewing) setHistorySource(config);
      const patient = await withTimeout(emrApi.getPatientByRoomId(roomId), 'Bedside chart');
      if (!isActive) return;
      setPatientLink(patient ? { patientId: patient.id, roomId } : null);
      onPatientLoadedRef.current?.(patient ?? null);
      setIsLoadingPatient(false);
      if (reviewing) return;
      if (config.patientChatEnabled) setHistorySource(config);
      else setHistoryState('ready');
    })().catch(() => {
      if (!isActive) return;
      setIsLoadingPatient(false);
      if (!reviewing) setHistoryState('failed');
      else setHistorySource(current => current ?? parseBedsideConfig(resolveAssignmentRoom({}, scenarioBaseline)));
    });

    return () => { isActive = false; };
  }, [assignmentId, roomId, scenarioBaseline, chartRetry, reviewing]);

  useEffect(() => {
    if (!historySource) return;
    let current = true;
    void (async () => {
      const { data, error } = await withTimeout(
        supabase.from('patient_chat_messages')
          .select('role, content')
          .eq('assignment_id', assignmentId)
          .order('created_at', { ascending: true }),
        'Bedside history',
      );
      if (!current) return;
      if (error || !data) throw new Error('Bedside history unavailable');
      setBedsideMessages(toBedsideTranscript(data, historySource.speaker, historySource.patientChatPrompt));
      setHistoryState('ready');
    })().catch(() => {
      if (current) setHistoryState('failed');
    });
    return () => { current = false; };
  }, [assignmentId, historySource, historyRetry]);

  useEffect(() => {
    void loadTimelineData(patientLink?.patientId ?? null);
  }, [loadTimelineData, patientLink?.patientId]);

  useEffect(() => {
    if (!assignmentId) return;

    const channel = supabase.channel(`assignment_timeline_${assignmentId}_${patientLink?.patientId ?? 'none'}`);

    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'student_room_assignments',
        filter: `id=eq.${assignmentId}`,
      },
      () => {
        void loadTimelineData(patientLink?.patientId ?? null);
      },
    );

    if (patientLink?.patientId) {
      const patientFilter = `patient_id=eq.${patientLink.patientId}`;
      (['medical_orders', 'lab_results', 'vital_signs', 'imaging_studies'] as const).forEach((table) => {
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table,
            filter: patientFilter,
          },
          () => {
            void loadTimelineData(patientLink.patientId);
          },
        );
      });
    }

    channel.subscribe();
    timelineSubscriptionRef.current = channel;

    return () => {
      if (timelineSubscriptionRef.current) {
        timelineSubscriptionRef.current.unsubscribe();
        timelineSubscriptionRef.current = null;
      }
    };
  }, [assignmentId, loadTimelineData, patientLink?.patientId]);

  const initializeChat = useCallback(async () => {
    if (!assignmentId || initializingRef.current) return;
    const scope = captureNurseScope();
    const canStart = () => !reviewingRef.current && isNurseScopeCurrent(scope);
    initializingRef.current = true;

    try {
      console.log('Starting chat initialization');

      await fetchMessages();
      // An empty saved transcript is still history. Never synthesize a page during review.
      if (!canStart()) return;
      await new Promise(resolve => setTimeout(resolve, 500));

      if (messagesRef.current.length > 0) {
        console.log('Messages already exist, skipping initial prompt');
        initializedRef.current = true;
        return;
      }

      const { data: existingMessages, error: checkError } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('assignment_id', assignmentId)
        .order('created_at', { ascending: true });

      if (checkError) throw checkError;

      if (existingMessages && existingMessages.length > 0) {
        console.log('Found messages in database, updating state');
        setMessages(existingMessages);
        messagesRef.current = existingMessages;
        messageIdsRef.current = new Set(
          existingMessages.map(existing => getMessageKey(existing))
        );
        initializedRef.current = true;
        return;
      }

      if (!canStart()) return;
      const { data: current, error: statusError } = await supabase
        .from('student_room_assignments')
        .select('status')
        .eq('id', assignmentId)
        .maybeSingle();
      if (statusError) throw statusError;
      if (!canStart() || !current?.status) return;
      if (current.status === 'completed') {
        setStatus('completed');
        return;
      }
      console.log('No messages found, generating initial prompt');

      const systemPrompt = await generateInitialPrompt(roomNumber);
      if (!canStart()) return;
      if (!systemPrompt) {
        throw new Error('Failed to generate initial prompt');
      }

      setIsLoading(true);
      try {
        const { data: aiResponse, error: aiError } = await supabase.functions.invoke<ChatFunctionResponse>('chat', {
          body: {
            assignmentId,
            messages: [
              { role: 'system', content: systemPrompt }
            ]
          }
        });

        if (aiError) throw aiError;
        if (!aiResponse?.chatMessage) {
          throw new Error('Assistant response missing chat message');
        }

        queueMessageForDisplay(aiResponse.chatMessage);

        await new Promise(resolve => setTimeout(resolve, 1000));

        if (messagesRef.current.length === 0 && messageTimeoutsRef.current.size === 0) {
          await fetchMessages();
        }
      } catch (error) {
        console.error('Error initializing chat:', error);
      } finally {
        setIsLoading(false);
      }

      initializedRef.current = true;
    } catch (error) {
      console.error('Error in chat initialization:', error);
    } finally {
      initializingRef.current = false;
    }
  }, [assignmentId, captureNurseScope, fetchMessages, isNurseScopeCurrent, queueMessageForDisplay, roomNumber]);

  // Set up subscription when component mounts
  useEffect(() => {
    if (assignmentId) {
      const subscription = supabase
        .channel(`chat_messages_${assignmentId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'chat_messages',
            filter: `assignment_id=eq.${assignmentId}`
          },
          (payload) => {
            console.log('New message received via subscription', payload);
            const newMessage = payload.new as ChatMessage;
            const shouldDelay =
              newMessage.role === 'assistant' &&
              newMessage.content !== '<completed>' &&
              !newMessage.triggered_completion;
            queueMessageForDisplay(newMessage, { simulateDelay: shouldDelay });
          }
        )
        .subscribe();

      subscriptionRef.current = subscription;

      if (!initializedRef.current && !initializingRef.current) {
        initializeChat();
      }

      return () => {
        console.log('Cleaning up subscription');
        if (subscriptionRef.current) {
          subscriptionRef.current.unsubscribe();
        }
        initializedRef.current = false;
      };
    }
  }, [assignmentId, queueMessageForDisplay, initializeChat]);

  const submitNurseTurn = async (userMessage: string, alreadySaved = false, persistedMessageId?: string) => {
    if (isLoading || isCompleting || !assignmentId || status === 'completed') return;
    const capturedAssignmentId = assignmentId;
    const requestScope = captureNurseScope();
    const isCurrent = () => isNurseScopeCurrent(requestScope);
    let saved = alreadySaved;
    let studentMessageId = persistedMessageId;
    setIsLoading(true);
    setNurseReplyError(null);
    setRetryNurseTurn(null);
    try {
      await runRecoverableNurseTurn({
        alreadySaved,
        isCurrent,
        save: async () => {
          const { data, error } = await supabase.from('chat_messages')
            .insert([{ assignment_id: capturedAssignmentId, role: 'student', content: userMessage }]).select();
          if (!isCurrent()) return;
          if (error) throw error;
          if (!data?.length) throw new Error('Student message could not be saved');
          studentMessageId = data[0].id;
          queueMessageForDisplay(data[0], { simulateDelay: false });
        },
        onSaved: () => { saved = true; },
        reply: async () => {
          if (!isCurrent()) return;
          // Read the durable timeline instead of racing the asynchronous UI
          // queue. A lost HTTP response may already have persisted a reply.
          const { data: history, error: historyError } = await supabase.from('chat_messages')
            .select('*').eq('assignment_id', capturedAssignmentId).order('created_at', { ascending: true });
          if (!isCurrent()) return;
          if (historyError) throw historyError;
          const timeline = history ?? [];
          const persistedReply = findPersistedNurseReply(timeline, studentMessageId);
          if (alreadySaved && persistedReply) {
            queueMessageForDisplay(persistedReply, { simulateDelay: false });
            return;
          }
          const systemPrompt = await generateInitialPrompt(roomNumber);
          if (!isCurrent()) return;
          if (!systemPrompt) throw new Error('Failed to generate system prompt');
          const { data: aiResponse, error: aiError } = await supabase.functions.invoke<ChatFunctionResponse>('chat', {
            body: {
              assignmentId: capturedAssignmentId,
              messages: [
                { role: 'system', content: systemPrompt },
                ...timeline.map(m => ({ role: m.role === 'student' ? 'user' : 'assistant', content: m.content })),
              ],
            },
          });
          if (!isCurrent()) return;
          if (aiError) throw aiError;
          if (!aiResponse?.chatMessage) throw new Error('Assistant response missing chat message');
          queueMessageForDisplay(aiResponse.chatMessage);
        },
      });
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Error in chat:', error);
      if (!saved) setInput(userMessage);
      setRetryNurseTurn({ assignmentId: capturedAssignmentId, message: userMessage, saved, studentMessageId });
      setNurseReplyError({ assignmentId: capturedAssignmentId, message: saved
        ? 'Your message was saved, but the nurse reply could not be loaded. Retry the reply without resending your message.'
        : 'Your message could not be saved. Your draft has been restored; check your connection and try again.' });
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading || isCompleting || !assignmentId || status === 'completed') return;
    const userMessage = input.trim();
    setInput('');
    await submitNurseTurn(userMessage);
  };

  const completeAssignment = async () => {
    if (reviewing || !assignmentId || isCompleting || isSavingProgressNote) return;

    const progressNote = progressNoteDraft.trim();
    if (!progressNote) return;
    const completedAt = new Date().toISOString();

    setIsCompleting(true);
    setIsSavingProgressNote(true);
    try {
      // Persist completion metadata first so we never land in a completed-without-note state.
      const { data: savedRow, error: updateError } = await supabase
        .from('student_room_assignments')
        .update({
          status: 'completed',
          feedback_status: 'pending',
          completed_at: completedAt,
          student_progress_note: progressNote,
          diagnosis: null,
          treatment_plan: null,
          feedback_error: null,
        })
        .eq('id', assignmentId)
        .select('completed_at,feedback_status')
        .single();

      if (updateError) throw updateError;
      // The database may stamp completed_at itself (server clock) and ignore the browser value, so the local
      // timeline uses the value read back after the save. If the read-back has no timestamp, it stays unknown
      // rather than falling back to the browser clock, so the UI and downloads cannot disagree.
      const savedCompletedAt = savedCompletedAtFrom(savedRow);

      setStatus('completed');
      // Confirmed (saved and read back): tell this browser's other windows (e.g. an open EMR) to re-check the assignment.
      announceAssignmentCompleted(assignmentId);
      if (savedRow?.feedback_status === null) {
        setAssignmentTimeline({ status:'completed', student_progress_note:null, completed_at:savedCompletedAt, completion_hint_views:{} });
        setShowCompletionConfirm(false);
        setProgressNoteDraft('');
        setRefreshAfterQualtrics(true);
        setShowQualtrics(true);
        return;
      }
      setAssignmentTimeline({
        status: 'completed',
        student_progress_note: progressNote,
        completed_at: savedCompletedAt,
        completion_hint_views: completionHintViews,
      });

      // Add completion marker message after assignment update succeeds.
      const { data: completionResponse, error: completionError } = await supabase.functions.invoke<ChatFunctionResponse>('chat', {
        body: {
          assignmentId,
          contentOverride: '<completed>',
          triggeredCompletion: true
        }
      });

      if (completionError) {
        console.error('Error inserting completion marker message:', completionError);
      } else if (!completionResponse?.chatMessage) {
        console.error('Assistant completion message missing from response');
      } else {
        queueMessageForDisplay(completionResponse.chatMessage, { simulateDelay: false });
      }

      // Do not hold the completion control open while the evaluator calls the
      // model. The assignment is already durably completed; feedback status is
      // persisted as pending and the assignment/debrief surfaces can show
      // progress or retry. Keeping this request fire-and-forget also prevents
      // a slow evaluator from making a learner believe completion failed.
      void supabase.functions.invoke('generate-feedback', {
        body: { assignmentId },
      }).then(({ error: feedbackError }) => {
        if (feedbackError) console.error('Error triggering feedback generation:', feedbackError);
      }).catch((feedbackError) => {
        console.error('Error triggering feedback generation:', feedbackError);
      });

      setShowCompletionConfirm(false);
      setProgressNoteDraft('');
      setRefreshAfterQualtrics(true);
      setShowQualtrics(true);
    } catch (error) {
      console.error('Error completing assignment:', error);
      alert('Error completing assignment. Please try again.');
    } finally {
      setIsCompleting(false);
      setIsSavingProgressNote(false);
    }
  };

  const closeCompletionConfirm = () => {
    setExpandedCompletionHints({});
    setShowCompletionConfirm(false);
  };

  const toggleCompletionHint = async (key: CompletionHintKey) => {
    if (reviewing) return;
    const nextExpanded = !expandedCompletionHints[key];
    setExpandedCompletionHints((prev) => ({
      ...prev,
      [key]: nextExpanded,
    }));

    if (!assignmentId || completionHintViews[key]?.viewedAt) return;

    const viewedAt = new Date().toISOString();
    const nextViews = recordCompletionHintView(completionHintViews, key, viewedAt);
    setCompletionHintViews(nextViews);
    setAssignmentTimeline((prev) =>
      prev
        ? {
            ...prev,
            completion_hint_views: nextViews,
          }
        : prev,
    );

    const { error } = await supabase
      .from('student_room_assignments')
      .update({
        completion_hint_views: nextViews,
      })
      .eq('id', assignmentId);

    if (error) {
      console.error('Error recording completion hint view:', error);
    }
  };

  const handleGoToEmr = () => {
    if (!patientLink && !roomId) return;
    const params = new URLSearchParams();
    if (patientLink?.patientId) {
      params.set('patientId', patientLink.patientId);
    }
    if (roomId) {
      params.set('roomId', String(roomId));
    }
    if (assignmentId) {
      params.set('assignmentId', assignmentId);
    }
    navigate(`/emr${params.toString() ? `?${params.toString()}` : ''}`);
  };

  const handleBedsideContinue = async () => {
    if (!assignmentId || isCompleting || reviewing || status === 'bedside') return;
    setIsCompleting(true);
    try {
      const { error: updateError } = await supabase
        .from('student_room_assignments')
        .update({
          status: 'bedside',
        })
        .eq('id', assignmentId)
        .in('status', ['assigned', 'in_progress']);
      if (updateError) throw updateError;
      if (reviewingRef.current) return;
      setStatus('bedside');
      setAssignmentTimeline((prev) =>
        prev
          ? {
              ...prev,
              status: 'bedside',
            }
          : prev,
      );
    } catch (error) {
      console.error('Error starting bedside assessment:', error);
      alert('Error recording bedside visit. Please try again.');
    } finally {
      setIsCompleting(false);
    }
  };

  const submitPatientQuestion = async (question: string) => {
    if (historyState !== 'ready' || reviewing || sendingQuestion.current || !question || !bedsideConfig.patientChatEnabled || !bedsideConfig.patientChatPrompt) return;

    const previous = pendingQuestion.current;
    const requestId = previous?.question === question ? previous.id : crypto.randomUUID();
    pendingQuestion.current = { question, id: requestId };
    sendingQuestion.current = true;

    const nextMessages: BedsidePatientMessage[] = [
      ...bedsideMessages,
      { role: 'student', content: question },
    ];
    setBedsideError(null);
    setBedsideMessages(nextMessages);
    setIsPatientReplying(true);

    try {
      const { error: saveQuestionError } = await supabase.from('patient_chat_messages').insert({
        assignment_id: assignmentId,
        client_message_id: requestId,
        role: 'student',
        content: question,
      });
      if (reviewingRef.current) return;
      if (saveQuestionError && saveQuestionError.code !== '23505') throw saveQuestionError;
      const { data, error } = await supabase.functions.invoke<{ message: string; role?: 'patient' | 'caregiver' | null }>('patient-chat', {
        body: {
          assignmentId,
          clientMessageId: requestId,
          messages: nextMessages.map((message) => ({
            role: message.role === 'student' ? 'user' : 'assistant',
            content: message.content,
          })),
        },
      });

      if (reviewingRef.current) return;
      if (error) throw error;
      if (!data?.message) throw new Error('Patient response missing');
      const reply = readBedsideMessage(
        { role: data.role, content: data.message },
        bedsideConfig.speaker,
        bedsideConfig.patientChatPrompt,
      );
      setBedsideMessages(prev => [...prev, reply]);
      pendingQuestion.current = null;
      setBedsideInput('');
    } catch (error) {
      if (reviewingRef.current) return;
      console.error('Error in bedside patient chat:', error);
      setBedsideMessages((prev) => prev.filter((message, index) => !(index === prev.length - 1 && message.role === 'student' && message.content === question)));
      setBedsideInput(question);
      const errorSuffix = await getPatientChatErrorSuffix(error);
      if (reviewingRef.current) return;
      setBedsideError(`Patient conversation could not be loaded. Check your connection and Retry.${errorSuffix}`);
    } finally {
      sendingQuestion.current = false;
      setIsPatientReplying(false);
    }
  };

  const handlePatientChatSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void submitPatientQuestion(bedsideInput.trim());
  };

  const emrStatusLabel = roomId
    ? patientLink
      ? 'EMR linked'
      : isLoadingPatient
        ? 'Loading EMR...'
        : 'No EMR patient yet'
    : null;
  const composerDisabled = isLoading || isCompleting || status === 'completed';
  const canAddressCaregiver = supportsCaregiverReplies(bedsideConfig.patientChatPrompt);
  const bedsideAddressee = canAddressCaregiver ? 'patient or caregiver' : bedsideConfig.speaker;

  return (
    <section
      aria-label={`Room ${roomNumber} patient assessment`}
      data-testid="case-chat"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-none border-[hsl(var(--border))] bg-[hsl(var(--card))] sm:rounded-lg sm:border sm:shadow-sm"
    >
      <div className="shrink-0 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-2 py-2 sm:px-4">
        <h2 className="sr-only">Room {roomNumber} - Patient Assessment</h2>
        <CaseActionBar
          onBedside={() => {
            setShowBedsideHint(true);
            void handleBedsideContinue();
          }}
          onConsult={onOpenConsult}
          onOpenEmr={handleGoToEmr}
          onComplete={() => {
            setExpandedCompletionHints({});
            setShowCompletionConfirm(true);
          }}
          bedsideTitle={bedsideHint ? 'View bedside hint' : 'Go to bedside'}
          emrTitle={patientLink ? 'Open EMR for this room' : 'Open EMR to review patients'}
          emrDisabled={isLoadingPatient || (!patientLink && !roomId)}
          emrLoading={isLoadingPatient}
          completeDisabled={isCompleting || status === 'completed'}
          isCompleting={isCompleting}
          emrStatusLabel={emrStatusLabel}
        />
      </div>

      <div
        ref={transcriptRef}
        data-testid="chat-transcript"
        role="log"
        onScroll={(event) => {
          wasNearBottomRef.current = isNearBottom(event.currentTarget);
        }}
        aria-label="Nurse conversation"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[hsl(var(--background))] px-3 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--ring))] sm:px-5 sm:py-5"
      >
        <div className="mx-auto max-w-4xl">
          {reviewing && nurseHistory === 'failed' && (
            <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              Couldn’t load the saved nurse conversation.
              <button type="button" className="ml-2 font-semibold underline" onClick={() => void fetchMessages()}>
                Reload nurse conversation
              </button>
            </div>
          )}
          {(!reviewing || nurseHistory !== 'failed') && !timelineEntries.some(entry => entry.kind === 'message') && !isLoading && (
            <div className="rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-8 text-center text-sm text-[hsl(var(--muted-foreground))]">
              {!reviewing ? 'Chat messages will appear here.' : nurseHistory === 'loading'
                ? <span role="status">Loading nurse conversation…</span>
                : 'No nurse messages were recorded for this attempt.'}
            </div>
          )}

          <div className="relative space-y-3">
            {timelineEntries.filter(entry => entry.kind === 'message').map((entry) => (
              <div key={entry.id} className={`relative flex ${entry.kind === 'message' && entry.message.role === 'student' ? 'justify-end' : 'justify-start'}`}>
                {entry.kind === 'message' && (
                  <div
                    className={`w-full max-w-[44rem] rounded-xl border px-3.5 py-2.5 shadow-xs sm:w-[88%] ${
                      entry.message.role === 'student'
                        ? 'border-sky-300 bg-sky-50 text-slate-900'
                        : 'border-[hsl(var(--border))] bg-[hsl(var(--card))] text-slate-900'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-slate-600">
                      <User2 aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>{entry.message.role === 'student' ? 'You' : 'Nurse Althea'}</span>
                      <span className="font-medium text-slate-600">
                        {getTimelineTimestampLabel(entry.timestamp)}
                      </span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6">{entry.message.content}</p>
                  </div>
                )}
              </div>
            ))}

            {isLoading && (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-3 text-sm text-slate-600 shadow-xs">
                Loading...
              </div>
            )}

            {isAssistantTyping && !isLoading && (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-3 text-sm text-slate-600 shadow-xs">
                Nurse Althea is typing…
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>
      </div>

      {nurseReplyError && nurseReplyError.assignmentId === assignmentId && <div role="alert" className="shrink-0 border-t border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        <p>{nurseReplyError.message}</p>
        {retryNurseTurn && retryNurseTurn.assignmentId === assignmentId && retryNurseTurn.saved && <button type="button" disabled={isLoading || isCompleting || status === 'completed'} onClick={() => { void submitNurseTurn(retryNurseTurn.message, true, retryNurseTurn.studentMessageId); }} className="mt-2 font-semibold underline disabled:opacity-50">Retry nurse reply</button>}
      </div>}
      <form
        onSubmit={handleSubmit}
        data-testid="chat-composer"
        className="pb-safe shrink-0 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 pt-2 sm:px-4 sm:pt-3"
      >
        <div className="mx-auto flex max-w-4xl gap-2">
          <label htmlFor="nurse-chat-input" className="sr-only">Message the nurse</label>
          <input
            id="nurse-chat-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onFocus={() => {
              // Keep the newest message in view when the keyboard opens.
              window.setTimeout(scrollToBottom, 250);
            }}
            placeholder="Type your message..."
            autoComplete="off"
            enterKeyHint="send"
            className="min-h-[2.75rem] min-w-0 flex-1 rounded-lg border border-[hsl(var(--input))] bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))] disabled:bg-slate-100 sm:text-sm"
            disabled={composerDisabled}
          />
          <button
            type="submit"
            aria-label="Send nurse message"
            disabled={composerDisabled}
            className="inline-flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center rounded-lg bg-[hsl(var(--primary))] p-2 text-white hover:bg-[hsl(196_72%_22%)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2 disabled:opacity-50"
          >
            <Send aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
      </form>

      {showCompletionConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-2xl max-h-[95dvh] overflow-y-auto space-y-4">
            <h3 className="text-lg font-semibold">Finish this case?</h3>
            <div className="space-y-2 text-sm text-gray-600">
              <p>Write a concise progress note before finishing the case.</p>
              <p>Hints are available if you need them, but they stay hidden until you choose to reveal one.</p>
            </div>
            {(['assessmentHint', 'diagnosisDifferentiatorHint', 'planHint'] as const).some(
              (key) => completionHints[key].trim(),
            ) && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                <div className="flex items-center gap-2 text-sm font-medium text-amber-900">
                  <Lightbulb className="h-4 w-4" />
                  Optional completion hints
                </div>
                <div className="space-y-2">
                  {(['assessmentHint', 'diagnosisDifferentiatorHint', 'planHint'] as const)
                    .filter((key) => completionHints[key].trim())
                    .map((key) => (
                      <div key={key} className="rounded-md border border-amber-200 bg-white">
                        <button
                          type="button"
                          className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-medium text-amber-900"
                          onClick={() => {
                            void toggleCompletionHint(key);
                          }}
                        >
                          <span>
                            {expandedCompletionHints[key] ? 'Hide' : 'Show'} {getCompletionHintLabel(key).toLowerCase()}
                            {completionHintViews[key]?.viewedAt ? ' • viewed' : ''}
                          </span>
                          {expandedCompletionHints[key] ? (
                            <ChevronUp className="h-4 w-4" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                        </button>
                        {expandedCompletionHints[key] && (
                          <div className="border-t border-amber-100 px-3 py-2 text-sm text-gray-700 whitespace-pre-wrap">
                            {completionHints[key]}
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}
            {Object.values(completionHintViews).some((view) => Boolean(view?.viewedAt)) && (
              <p className="text-xs text-amber-700">
                Revealed hints are recorded and included in the case evaluation.
              </p>
            )}
            <div className="space-y-2">
              <p className="text-sm font-medium text-gray-800">Progress Note</p>
              <p className="text-sm text-gray-600">
                Include your assessment, working diagnosis, supporting findings, and plan in the note.
              </p>
              <textarea
                className="w-full min-h-[220px] rounded-md border border-gray-300 px-3 py-2 text-sm"
                value={progressNoteDraft}
                onChange={(e) => setProgressNoteDraft(e.target.value)}
                placeholder="Write your progress note..."
              />
            </div>
            <div className="space-y-2">
              <button
                className="w-full inline-flex items-center justify-center rounded-md bg-green-600 text-white px-4 py-2 text-sm font-medium hover:bg-green-700 disabled:opacity-50"
                onClick={() => {
                  void completeAssignment();
                }}
                disabled={
                  isCompleting ||
                  isSavingProgressNote ||
                  !progressNoteDraft.trim()
                }
              >
                {isCompleting || isSavingProgressNote ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                Complete case
              </button>
              <button
                className="w-full inline-flex items-center justify-center rounded-md border border-transparent bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200"
                onClick={closeCompletionConfirm}
              >
                Back to case
              </button>
            </div>
          </div>
        </div>
      )}

      {showBedsideHint && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-2xl max-h-[95dvh] overflow-y-auto space-y-4">
            <h3 className="text-lg font-semibold">Bedside Assessment</h3>
            {(bedsideConfig.exam || bedsideHint) && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs font-semibold uppercase text-slate-500">In-person findings</p>
                <p className="mt-1 text-sm text-gray-700 whitespace-pre-wrap">
                  {bedsideConfig.exam || bedsideHint}
                </p>
              </div>
            )}
            {historyState === 'loading' && <p role="status" className="text-sm text-slate-600">Loading bedside history…</p>}
            {historyState === 'failed' && (
              <div role="alert" className="flex items-center justify-between gap-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
                <span>Bedside history could not be loaded.</span>
                <button type="button" className="font-semibold underline" onClick={() => {
                  setHistoryState('loading');
                  if (historySource) setHistoryRetry(n => n + 1);
                  else setChartRetry(n => n + 1);
                }}>Retry history</button>
              </div>
            )}
            {reviewing && <p className="text-sm text-slate-600">Completed case · bedside history only</p>}
            {!reviewing && historyState === 'ready' && !bedsideConfig.patientChatConfigured && !bedsideError && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                Patient conversation could not be loaded. Retry after the room configuration is available.
              </div>
            )}
            {!reviewing && historyState === 'ready' && bedsideError && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <div className="flex items-center justify-between gap-3"><span>{bedsideError}</span><button type="button" className="font-semibold underline" disabled={historyState !== 'ready' || isPatientReplying || !bedsideInput.trim()} onClick={() => { setBedsideError(null); void submitPatientQuestion(bedsideInput.trim()); }}>Retry</button></div>
              </div>
            )}
            {!reviewing && bedsideConfig.patientChatConfigured && !bedsideConfig.patientChatEnabled && !bedsideError && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                {bedsideConfig.disableReason || 'This authored case does not allow the patient to participate in conversation.'}
              </div>
            )}
            {(reviewing || bedsideConfig.patientChatEnabled) && (
              <div className="space-y-3">
                <div className="max-h-80 space-y-2 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-3">
                  {historyState !== 'ready' ? null : bedsideMessages.length === 0 ? (
                    <p className="text-sm text-slate-500">{reviewing ? 'No bedside messages recorded.' : `Ask the ${bedsideAddressee} a focused bedside question.`}</p>
                  ) : (
                    bedsideMessages.map((message, index) => (
                      <div
                        key={`${message.role}-${index}`}
                        className={`rounded-md border px-3 py-2 text-sm ${
                          message.role === 'student'
                            ? 'ml-8 border-blue-200 bg-blue-50 text-slate-900'
                            : 'mr-8 border-slate-200 bg-white text-slate-900'
                        }`}
                      >
                        <p className="text-[11px] font-semibold uppercase text-slate-500">
                          {getBedsideSpeakerLabel(message.role)}
                        </p>
                        <p className="mt-1 whitespace-pre-wrap">{bedsideDisplayText(message)}</p>
                      </div>
                    ))
                  )}
                  {!reviewing && isPatientReplying && (
                    <div className="mr-8 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500">
                      {canAddressCaregiver ? 'Waiting for a bedside reply…' : `${getBedsideSpeakerLabel(bedsideConfig.speaker)} is answering…`}
                    </div>
                  )}
                </div>
                {!reviewing && <form onSubmit={handlePatientChatSubmit} className="flex flex-col gap-2">
                  <label htmlFor="bedside-question" className="text-sm font-medium text-slate-700">Ask the {bedsideAddressee} a question</label>
                  <div className="flex gap-2">
                  <textarea
                    id="bedside-question"
                    value={bedsideInput}
                    onChange={(event) => setBedsideInput(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
                    rows={3}
                    className="min-h-20 flex-1 resize-y rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    placeholder={`Ask the ${bedsideAddressee}...`}
                    disabled={historyState !== 'ready' || isPatientReplying}
                  />
                  <button
                    type="submit"
                    aria-label="Send bedside question"
                    disabled={historyState !== 'ready' || isPatientReplying || !bedsideInput.trim()}
                    className="inline-flex items-center rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {isPatientReplying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </button>
                  </div>
                </form>}
              </div>
            )}
            <div className="space-y-2">
              <button
                className="w-full inline-flex items-center justify-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                onClick={() => setShowBedsideHint(false)}
              >
                Back to case
              </button>
            </div>
          </div>
        </div>
      )}

      {showQualtrics && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
              <h3 className="text-base font-semibold">Case Reflection</h3>
              <button
                className="inline-flex items-center justify-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                onClick={() => {
                  setShowQualtrics(false);
                  if (refreshAfterQualtrics) {
                    setRefreshAfterQualtrics(false);
                    navigate(0);
                  }
                }}
              >
                Close
              </button>
            </div>
            <div className="h-[75vh] w-full">
              <iframe
                title="Case Reflection Survey"
                src="https://blueq.co1.qualtrics.com/jfe/form/SV_7VZqjp5mYkwvJm6"
                className="h-full w-full"
                allow="fullscreen"
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
