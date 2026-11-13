import { GoogleGenAI, Modality } from '@google/genai'

function createAudioPlayer() {
  let audioContext = null
  let nextStartTime = 0

  async function initialize() {
    audioContext = new AudioContext({
      sampleRate: 24000,
    })

    await audioContext.resume()
    nextStartTime = audioContext.currentTime
  }

  function play(base64Audio) {
    if (!audioContext) return

    // Decode base64 into raw PCM bytes.
    const binary = atob(base64Audio)
    const bytes = Uint8Array.from(binary, (char) =>
      char.charCodeAt(0)
    )

    // Gemini returns signed 16-bit little-endian PCM.
    const view = new DataView(bytes.buffer)
    const samples = new Float32Array(bytes.length / 2)

    for (let i = 0; i < samples.length; i++) {
      samples[i] = view.getInt16(i * 2, true) / 32768
    }

    // Create a mono audio buffer at 24 kHz.
    const buffer = audioContext.createBuffer(
      1,
      samples.length,
      24000
    )

    buffer.copyToChannel(samples, 0)

    const source = audioContext.createBufferSource()
    source.buffer = buffer
    source.connect(audioContext.destination)

    // Schedule each chunk immediately after the previous one.
    const startTime = Math.max(
      audioContext.currentTime,
      nextStartTime
    )

    source.start(startTime)
    nextStartTime = startTime + buffer.duration
  }

  async function close() {
    if (audioContext) {
      await audioContext.close()
      audioContext = null
    }
  }

  return {
    initialize,
    play,
    close,
  }
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const GEMINI_TOKEN_URL =
  'https://fwzbjteklwpxbonyedhz.supabase.co/functions/v1/gemini-token'

export async function createGeminiLiveSession({ onTurnComplete, onInputTranscription, onOutputTranscription, } = {}) {
  const audioPlayer = createAudioPlayer()
await audioPlayer.initialize()
  const response = await fetch( `${SUPABASE_URL}/functions/v1/gemini-token`, 
    {
    method: 'POST',
    headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  })

  if (!response.ok) {
  const error = await response.json()

  console.error('Gemini token error:', error)

  throw new Error(
    error.details?.error?.message ||
    error.error ||
    'Failed to get Gemini token'
  )
}

  const { token } = await response.json()

  const ai = new GoogleGenAI({
  apiKey: token,
  httpOptions: {
    apiVersion: 'v1alpha',
  },
})

  let outputTurnStarted = false

  const session = await ai.live.connect({
    model: 'gemini-3.8-live',
    config: {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: true,
        },
      },


    },


    callbacks: {
      onopen() {
        console.log('Gemini Live connected')
      },

      onmessage(message) {
  const serverContent = message.serverContent
  console.log('Gemini event:', {
  inputTranscription: serverContent?.inputTranscription,
  outputTranscription: serverContent?.outputTranscription,
  turnComplete: serverContent?.turnComplete,
  waitingForInput: serverContent?.waitingForInput,
})

if (serverContent?.inputTranscription) {
  console.log(
    'Candidate transcription details:',
    JSON.stringify(serverContent.inputTranscription)
  )
}

 // Capture the candidate's spoken answer securely.
  let transcription = serverContent?.inputTranscription?.text

  if (!transcription && serverContent?.inputTranscription?.parts) {
    transcription = serverContent.inputTranscription.parts
      .map((p) => p.text)
      .filter(Boolean)
      .join(' ')
  }

  if (!transcription && serverContent?.userTurn?.parts) {
    transcription = serverContent.userTurn.parts
      .map((p) => p.text)
      .filter(Boolean)
      .join(' ')
  }

  if (transcription) {
    console.log('Candidate said:', transcription)
    onInputTranscription?.(transcription)
  }

  // Capture the AI's spoken response.
  const outputTranscription = serverContent?.outputTranscription?.text
  const turnComplete = serverContent?.turnComplete ?? false

  if (outputTranscription) {
  const isNewTurn = !outputTurnStarted

  console.log('Gemini said:', outputTranscription)

  onOutputTranscription?.(outputTranscription, {
    isNewTurn,
    turnComplete,
  })

  outputTurnStarted = true
} else if (turnComplete) {
  // Notify the output-transcription handler if Gemini's
  // completion signal arrives without a text chunk.
  onOutputTranscription?.('', {
    isNewTurn: false,
    turnComplete: true,
  })
}

  // Play the AI's audio response.
  const parts = serverContent?.modelTurn?.parts || []

  for (const part of parts) {
    if (
      part.inlineData?.mimeType?.startsWith('audio/pcm') &&
      part.inlineData.data
    ) {
      audioPlayer.play(part.inlineData.data)
    }
  }

  // Detect when the AI finishes its response.
  if (turnComplete) {
    console.log('Gemini finished speaking')
    onTurnComplete?.()
    outputTurnStarted = false
  }
},

      onerror(error) {
        console.error('Gemini Live error:', error)
      },

      onclose(event) {
        console.log('Gemini Live closed:', event.reason)
      },
    },
  })

  return {
  session,
  close: async () => {
    try {
      session.close()
    } finally {
      await audioPlayer.close()
    }
  },
}
}

export function sendInterviewQuestion(session, question) {
  session.sendClientContent({
    turns: [
      {
        role: 'user',
        parts: [
          {
            text: `You are a professional interviewer conducting a voice interview.

Ask the candidate this exact interview question aloud:
"${question}"

Do not change, rephrase, or add to the question. Speak naturally, then wait for the candidate's answer.`,
          },
        ],
      },
    ],
    turnComplete: true,
  })
}