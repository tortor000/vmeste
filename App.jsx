import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, Link as LinkIcon, MessageCircle, Play, Plus, Send, Users, Video, Wifi, WifiOff } from 'lucide-react'
import { isConfigured, supabase } from './supabase'
import { formatTime, getRoomCode, isDirectVideoUrl, isHttpUrl, makeRoomCode } from './lib'

const displayName = () => {
  const saved = localStorage.getItem('vmeste-name')
  return saved || `Гость ${Math.floor(100 + Math.random() * 900)}`
}

export default function App() {
  const initialCode = getRoomCode()
  const [roomCode, setRoomCode] = useState(initialCode)
  const [name, setName] = useState(displayName)
  const [nameDraft, setNameDraft] = useState(displayName)
  const [videoUrl, setVideoUrl] = useState('')
  const [videoType, setVideoType] = useState('mp4')
  const [room, setRoom] = useState(null)
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [members, setMembers] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [connected, setConnected] = useState(false)
  const [isHost, setIsHost] = useState(false)
  const videoRef = useRef(null)
  const channelRef = useRef(null)
  const applyingRemote = useRef(false)
  const lastCommand = useRef(0)

  const inviteUrl = useMemo(() => `${window.location.origin}/room/${roomCode}`, [roomCode])

  const enterRoom = useCallback(async (code, create = false, hostName = name) => {
    if (!isConfigured) {
      setError('Сначала подключите Supabase: заполните .env.local и выполните SQL из файла supabase/schema.sql.')
      return
    }
    setBusy(true)
    setError('')
    const normalized = code.toUpperCase().trim()
    try {
      if (create) {
        const { error: insertError } = await supabase.from('rooms').insert({
          code: normalized,
          host_name: hostName,
          video_url: '',
          video_kind: 'mp4',
          is_playing: false,
          position_seconds: 0,
          changed_at: new Date().toISOString()
        })
        if (insertError) throw insertError
      } else {
        const { data, error: selectError } = await supabase.from('rooms').select('*').eq('code', normalized).maybeSingle()
        if (selectError) throw selectError
        if (!data) throw new Error('Комната не найдена. Проверьте ссылку или код.')
      }
      setRoomCode(normalized)
      setIsHost(create)
      window.history.pushState({}, '', `/room/${normalized}`)
      const { data: initialRoom, error: roomError } = await supabase.from('rooms').select('*').eq('code', normalized).single()
      if (roomError) throw roomError
      setRoom(initialRoom)
      const { data: oldMessages, error: msgError } = await supabase.from('room_messages').select('*').eq('room_code', normalized).order('created_at', { ascending: true }).limit(100)
      if (msgError) throw msgError
      setMessages(oldMessages || [])
    } catch (e) {
      setError(e.message || 'Не удалось открыть комнату.')
    } finally {
      setBusy(false)
    }
  }, [name])

  useEffect(() => {
    if (initialCode && !room && isConfigured) enterRoom(initialCode, false)
    // Only process the initial deep link once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!roomCode || !room?.code || !supabase) return
    const channel = supabase.channel(`room:${roomCode}`, {
      config: { presence: { key: `${name}-${Math.random().toString(36).slice(2, 7)}` } }
    })
    channel
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `code=eq.${roomCode}` }, payload => {
        setRoom(payload.new)
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_messages', filter: `room_code=eq.${roomCode}` }, payload => {
        setMessages(current => current.some(m => m.id === payload.new.id) ? current : [...current, payload.new])
      })
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState()
        const people = Object.values(state).flat().map(p => p.name).filter(Boolean)
        setMembers([...new Set(people)])
      })
      .subscribe(async status => {
        if (status === 'SUBSCRIBED') {
          setConnected(true)
          await channel.track({ name, online_at: new Date().toISOString() })
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setConnected(false)
      })
    channelRef.current = channel
    return () => {
      setConnected(false)
      supabase.removeChannel(channel)
      channelRef.current = null
    }
  }, [roomCode, room?.code, name])

  useEffect(() => {
    if (!room || !videoRef.current || room.video_kind !== 'mp4' || !room.video_url) return
    const el = videoRef.current
    const target = Number(room.position_seconds || 0)
    const apply = async () => {
      if (Math.abs((el.currentTime || 0) - target) > 1.5) {
        applyingRemote.current = true
        try { el.currentTime = target } catch {}
      }
      if (room.is_playing && el.paused) {
        try { await el.play() } catch { /* Mobile browsers may require a local tap first. */ }
      } else if (!room.is_playing && !el.paused) {
        el.pause()
      }
      window.setTimeout(() => { applyingRemote.current = false }, 350)
    }
    if (el.readyState >= 1) apply()
    else el.addEventListener('loadedmetadata', apply, { once: true })
    return () => el.removeEventListener('loadedmetadata', apply)
  }, [room?.video_url, room?.video_kind, room?.position_seconds, room?.is_playing])

  const updateRoom = async patch => {
    if (!supabase || !roomCode) return
    const { error: updateError } = await supabase.from('rooms').update({ ...patch, changed_at: new Date().toISOString() }).eq('code', roomCode)
    if (updateError) setError(updateError.message)
  }

  const setVideo = async () => {
    if (!isHttpUrl(videoUrl)) return setError('Вставьте корректную ссылку, начинающуюся с http:// или https://')
    if (videoType === 'mp4' && !isDirectVideoUrl(videoUrl)) {
      return setError('Для режима MP4 нужна прямая ссылка на видеофайл с расширением .mp4, .webm или .m4v.')
    }
    setError('')
    await updateRoom({ video_url: videoUrl.trim(), video_kind: videoType, is_playing: false, position_seconds: 0 })
  }

  const sendPlayback = async (playing, position) => {
    if (applyingRemote.current || !room || room.video_kind !== 'mp4') return
    const now = Date.now()
    if (now - lastCommand.current < 500 && playing === room.is_playing) return
    lastCommand.current = now
    await updateRoom({ is_playing: playing, position_seconds: Math.max(0, position || 0) })
  }

  const sendMessage = async e => {
    e.preventDefault()
    if (!draft.trim() || !supabase) return
    const text = draft.trim().slice(0, 1000)
    setDraft('')
    const { error: insertError } = await supabase.from('room_messages').insert({ room_code: roomCode, sender_name: name, body: text })
    if (insertError) setError(insertError.message)
  }

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setError('Не удалось скопировать ссылку. Скопируйте её вручную: ' + inviteUrl)
    }
  }

  const create = () => {
    localStorage.setItem('vmeste-name', nameDraft.trim() || 'Гость')
    setName(nameDraft.trim() || 'Гость')
    const code = makeRoomCode()
    enterRoom(code, true, nameDraft.trim() || 'Гость')
  }

  if (!room) {
    return <main className="shell home">
      <div className="brand"><span className="brand-icon">🍿</span><span>вместе</span></div>
      <p className="eyebrow">КИНО ЛУЧШЕ ВМЕСТЕ</p>
      <section className="hero">
        <div className="hero-art"><div className="screen"><span>▶</span></div><div className="popcorn">🍿</div></div>
        <h1>Смотрите кино<br/><em>на расстоянии.</em></h1>
        <p>Создай комнату, отправь ссылку друзьям и включайте фильм вместе.</p>
      </section>
      <section className="panel">
        <label htmlFor="nickname">Как тебя называть?</label>
        <input id="nickname" value={nameDraft} maxLength={24} onChange={e => setNameDraft(e.target.value)} placeholder="Твой никнейм"/>
        <button className="primary full" onClick={create} disabled={busy}>{busy ? 'Создаём…' : <><Plus size={18}/> Создать комнату</>}</button>
        {roomCode && <button className="secondary full" onClick={() => enterRoom(roomCode, false)}>Вернуться в комнату {roomCode}</button>}
        <div className="join">
          <span>Уже есть приглашение?</span>
          <form onSubmit={e => { e.preventDefault(); enterRoom((new FormData(e.currentTarget)).get('code'), false) }}>
            <input name="code" placeholder="Код комнаты" aria-label="Код комнаты"/>
            <button className="secondary" type="submit" disabled={busy}>Войти</button>
          </form>
        </div>
      </section>
      {!isConfigured && <div className="notice"><WifiOff size={17}/> Подключите Supabase по инструкции в README, чтобы комнаты стали общими для разных телефонов.</div>}
      {error && <div className="error">{error}</div>}
      <footer>Бесплатная первая версия · Без установки из магазина</footer>
    </main>
  }

  return <main className="shell room-page">
    <header className="room-top">
      <button className="icon-btn" onClick={() => { setRoom(null); setRoomCode(null); window.history.pushState({}, '', '/') }} aria-label="Назад"><ArrowLeft/></button>
      <div><div className="brand small">🍿 вместе</div><div className="muted">Комната {roomCode}</div></div>
      <div className={`status ${connected ? 'online' : ''}`}><span/> {connected ? 'На связи' : 'Подключение'}</div>
    </header>

    <section className="video-card">
      {room.video_url ? room.video_kind === 'mp4' ? (
        <div className="video-wrap">
          <video
            ref={videoRef}
            src={room.video_url}
            controls
            playsInline
            preload="metadata"
            onPlay={e => sendPlayback(true, e.currentTarget.currentTime)}
            onPause={e => sendPlayback(false, e.currentTarget.currentTime)}
            onSeeked={e => sendPlayback(!e.currentTarget.paused, e.currentTarget.currentTime)}
            onTimeUpdate={e => {
              if (!applyingRemote.current && room.is_playing && Math.abs(e.currentTarget.currentTime - Number(room.position_seconds || 0)) > 3) {
                // Drift correction is intentionally conservative; full clock-based sync can be added next.
              }
            }}
          />
        </div>
      ) : (
        <div className="embed-wrap"><iframe src={room.video_url} title="Видеоплеер" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"/></div>
      ) : (
        <div className="empty-video"><Video size={42}/><strong>Здесь будет ваш фильм</strong><span>Добавьте прямую MP4-ссылку или ссылку на встраиваемый плеер.</span></div>
      )}
      <div className="video-meta"><span><Wifi size={15}/> Синхронизация комнаты</span><span>{room.video_kind === 'mp4' ? 'MP4-плеер' : 'Внешний плеер'}</span></div>
    </section>

    <section className="panel source-panel">
      <h2><LinkIcon size={18}/> Добавить видео</h2>
      <div className="tabs">
        <button className={videoType === 'mp4' ? 'active' : ''} onClick={() => setVideoType('mp4')}>MP4</button>
        <button className={videoType === 'embed' ? 'active' : ''} onClick={() => setVideoType('embed')}>Видеосайт / VK embed</button>
      </div>
      <input value={videoUrl} onChange={e => setVideoUrl(e.target.value)} placeholder={videoType === 'mp4' ? 'https://example.com/movie.mp4' : 'https://.../embed/...'} />
      <button className="primary full" onClick={setVideo}>Открыть для всех</button>
      {videoType === 'embed' && <p className="hint">Вставляйте адрес встраиваемого плеера (iframe URL), если сайт разрешает встраивание. Обычная страница видеосайта может не работать.</p>}
    </section>

    <section className="panel invite-panel">
      <div><h2>Пригласи друзей</h2><p>Отправь ссылку — они попадут прямо сюда.</p></div>
      <button className="secondary copy" onClick={copyInvite}>{copied ? <Check size={17}/> : <Copy size={17}/>} {copied ? 'Скопировано' : 'Копировать ссылку'}</button>
      <code>{inviteUrl}</code>
    </section>

    <section className="panel people-panel">
      <h2><Users size={18}/> В комнате <span className="count">{members.length || 1}</span></h2>
      <div className="people-list">{(members.length ? members : [name]).map((person, i) => <span className="person" key={`${person}-${i}`}><span className="avatar">{person.slice(0,1).toUpperCase()}</span>{person}{person === room.host_name && <small>организатор</small>}</span>)}</div>
    </section>

    <section className="panel chat-panel">
      <h2><MessageCircle size={18}/> Общий чат</h2>
      <div className="messages">
        {messages.length === 0 ? <div className="chat-empty">Пока тихо. Напиши что-нибудь 👋</div> : messages.map(msg => <div className="message" key={msg.id}><b>{msg.sender_name}</b><span>{msg.body}</span><time>{new Date(msg.created_at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</time></div>)}
      </div>
      <form className="chat-form" onSubmit={sendMessage}><input value={draft} onChange={e => setDraft(e.target.value)} placeholder="Написать сообщение…" maxLength={1000}/><button className="primary send" type="submit" disabled={!draft.trim()} aria-label="Отправить"><Send size={18}/></button></form>
    </section>
    {error && <div className="error">{error}</div>}
    <footer>«Вместе» · Кино лучше вместе ❤️</footer>
  </main>
}
