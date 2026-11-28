import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { UserStore } from '../store/UserStore'
import { v4 as uuidv4 } from 'uuid'
import { Autocomplete } from './Autocomplete'
import { MaterialRow } from './MaterialRow'
import { ValidationBadge } from './ValidationBadge'
import { OcrStatus } from './OcrStatus'
import { CaptureOverlay } from './CaptureOverlay'
import { CapturePreview } from './CapturePreview'
import { DEPOSIT_TYPES } from '../data/deposits'
import { formatScu, isMilli, massDecimalsAllowed, materialVolume, parseMass, parseVolume, volumeFromOcr } from '../data/volume'
import { REGIONS_BY_GRAVITY_WELL } from '../data/regions'
import { useSession } from '../store/SessionStore'
import { IndexedDBCache } from '../store/IndexedDBCache'
import { runPipeline } from '../ocr/OcrPipeline'
import { runPreviewPipeline, type PipelinePreviewResult } from '../ocr/PreviewPipeline'
import { stopStream } from '../ocr/ScreenCapture'
import { positionDetails, positionSummary, type ShipPosition } from '../ocr/ShipPosition'
import type { CaptureRegion, OcrStatus as OcrStatusType } from '../ocr/types'
import type { Session, Scan, Material, MaterialFormRow, ScanFormData, ValidationResult } from '../types'

interface Props {
  session: Session
  onSessionUpdated: (session: Session) => void
  preloadedScan?: { scan: Scan; materials: Material[] } | null
  onPreloadConsumed?: () => void
}

const EMPTY_MATERIAL: MaterialFormRow = { type: '', amount: '', quality: '' }

function isRowFilled(row: MaterialFormRow): boolean {
  return row.type !== '' || row.amount !== '' || row.quality !== ''
}

function isRowComplete(row: MaterialFormRow): boolean {
  return row.type !== '' && row.amount !== '' && row.quality !== ''
}

function validate(form: ScanFormData, _session: Session, getClusterDeposit: (id: string) => string | undefined, clusterId: string): ValidationResult {
  const errors: string[] = []
  const filledRows = form.materials.filter(isRowFilled)
  const completeRows = filledRows.filter(isRowComplete)
  const incompleteRows = filledRows.filter(r => !isRowComplete(r))

  // Material completeness
  if (incompleteRows.length > 0) {
    errors.push(`${incompleteRows.length} material row(s) are incomplete (need type, amount, and quality)`)
  }

  // Amount sum check
  if (completeRows.length > 0) {
    const sum = completeRows.reduce((s, r) => s + parseFloat(r.amount), 0)
    const tolerance = 0.009 * completeRows.length
    if (Math.abs(sum - 100) > tolerance) {
      errors.push(`Material amounts sum to ${sum.toFixed(2)}%, expected 100% (\u00b1${tolerance.toFixed(3)}%)`)
    }
  }

  // Quality check
  for (const row of completeRows) {
    const quality = parseInt(row.quality, 10)
    if (quality > 1000) {
      errors.push(`Material quality cannot exceed 1000 (got ${quality})`)
      break
    }
  }

  // Volume (SCU, or mSCU for deposits under 1 SCU) and mass. No mass >= 100x volume rule: the
  // mSCU volumes it guarded against are read and converted now
  const mass = parseMass(form.mass)
  const volume = parseVolume(form.volume)
  if (form.mass && mass === null) {
    errors.push(`Mass "${form.mass}" is not valid`)
  }
  if (form.volume && volume === null) {
    errors.push(`Volume "${form.volume}" is not valid (e.g. 12.90, or 25.26m for mSCU)`)
  }
  if (mass !== null && !massDecimalsAllowed(form.mass, volume)) {
    errors.push(`Mass (${form.mass}) has decimals, which the HUD only shows for deposits under 1 SCU (volume in mSCU)`)
  }

  // Cluster deposit consistency
  const existingDeposit = getClusterDeposit(clusterId)
  if (existingDeposit && form.deposit && existingDeposit !== form.deposit) {
    errors.push(`Cluster deposit must be "${existingDeposit}", got "${form.deposit}"`)
  }

  // Basic required fields
  if (!form.deposit) errors.push('Deposit type is required')
  if (!form.mass) errors.push('Mass is required')
  if (!form.resistance && form.resistance !== '0') errors.push('Resistance is required')
  if (!form.instability && form.instability !== '0') errors.push('Instability is required')
  if (!form.volume) errors.push('Volume is required')
  if (completeRows.length === 0) errors.push('At least one complete material row is required')

  return { valid: errors.length === 0, errors }
}

/**
 * Where the ship was when the staged scan was captured (read-only, the game's debug text);
 * `missing` is shown when there is none (empty: no line, for players who never turn it on).
 */
function ShipPositionLine({ position, missing }: { position: ShipPosition | null; missing: string }) {
  if (position) {
    return (
      <div className="scan-position" title={positionDetails(position)}>
        Position: {positionSummary(position)}
      </div>
    )
  }
  return missing ? <div className="scan-position scan-position-missing">{missing}</div> : null
}

export function ScanForm({ session, onSessionUpdated, preloadedScan, onPreloadConsumed }: Props) {
  const { addScan, updateScan, getClusterDeposit, state } = useSession()
  const [hotkeys, setHotkeys] = useState(() => UserStore.loadSettings().hotkeys)
  const [clusterId, setClusterId] = useState(session.clusterHistory[session.clusterHistory.length - 1])
  const [clusterHistory, setClusterHistory] = useState([...session.clusterHistory])

  const [form, setForm] = useState<ScanFormData>({
    deposit: '',
    region: session.region || '',
    mass: '',
    resistance: '',
    instability: '',
    volume: '',
    materials: [{ ...EMPTY_MATERIAL }],
  })

  const [showErrors, setShowErrors] = useState(false)
  const [duplicateWarning, setDuplicateWarning] = useState(false)
  const [editingCaptureId, setEditingCaptureId] = useState<string | null>(null)
  const [editingTimestamp, setEditingTimestamp] = useState<string | null>(null)
  // Where the ship was (the game's debug text), read-only: of the last capture, or of the scan
  // being edited (an edit keeps the scan's own position)
  const [stagedPosition, setStagedPosition] = useState<ShipPosition | null>(null)
  const [editingPosition, setEditingPosition] = useState<ShipPosition | null>(null)
  const [positionNote, setPositionNote] = useState('')
  // An edited scan keeps its own system and body, also after the session has moved on
  const [editingPlace, setEditingPlace] = useState<{ system: string; gravityWell: string } | null>(null)
  const place = (editingCaptureId && editingPlace) || session

  // A location change in the session header moves the Region field along (React's "adjust state
  // when a prop changes"); a scan being edited keeps its region
  const sessionPlace = `${session.system}\n${session.gravityWell}\n${session.region}`
  const [seenPlace, setSeenPlace] = useState(sessionPlace)
  if (sessionPlace !== seenPlace) {
    setSeenPlace(sessionPlace)
    if (!editingCaptureId) setForm(f => ({ ...f, region: session.region || '' }))
  }

  // Load data from a previously saved scan into the form
  useEffect(() => {
    if (!preloadedScan) return
    const { scan, materials } = preloadedScan
    setForm({
      deposit: scan.deposit,
      region: scan.region === 'none' ? '' : scan.region,
      mass: String(scan.mass),
      resistance: String(scan.resistance),
      instability: String(scan.instability),
      volume: String(scan.volume),
      materials: materials.length > 0
        ? materials.map(m => ({ type: m.type, amount: String(m.amount), quality: String(m.quality) }))
        : [{ ...EMPTY_MATERIAL }],
    })
    setClusterId(scan.clusterId)
    setEditingCaptureId(scan.captureId)
    setEditingTimestamp(scan.timestamp)
    setEditingPosition(scan.position ?? null)
    setEditingPlace({ system: scan.system, gravityWell: scan.gravityWell })
    setShowErrors(false)
    onPreloadConsumed?.()
  }, [preloadedScan]) // eslint-disable-line react-hooks/exhaustive-deps

  // Clear duplicate warning when the form data changes
  useEffect(() => {
    setDuplicateWarning(false)
  }, [form])

  // OCR state
  const [ocrStatus, setOcrStatus] = useState<OcrStatusType>('idle')
  const [ocrMessage, setOcrMessage] = useState(() => `Press ${UserStore.loadSettings().hotkeys.capture} to capture`)
  const [ocrConfidence, setOcrConfidence] = useState<number | undefined>(undefined)
  const [captureRegion, setCaptureRegion] = useState<CaptureRegion | null>(null)
  const [showOverlay, setShowOverlay] = useState(false)
  const [previewResult, setPreviewResult] = useState<PipelinePreviewResult | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const saveRef = useRef<() => Promise<void>>(null)

  // Load stored capture region on mount
  useEffect(() => {
    IndexedDBCache.getCaptureRegion().then(r => {
      if (r) setCaptureRegion(r)
    })
    return () => { stopStream() }
  }, [])

  // Pre-fill deposit from cluster
  const clusterDeposit = getClusterDeposit(clusterId)

  const validation = useMemo(
    () => validate(form, session, getClusterDeposit, clusterId),
    [form, session, getClusterDeposit, clusterId],
  )

  // Individual checks for badges
  const filledRows = form.materials.filter(isRowFilled)
  const completeRows = filledRows.filter(isRowComplete)
  const amountSum = completeRows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0)
  const tolerance = 0.009 * completeRows.length
  const volumeScu = parseVolume(form.volume)

  const checks = {
    completeness: filledRows.length > 0 && filledRows.every(isRowComplete),
    amountSum: completeRows.length > 0 && Math.abs(amountSum - 100) <= tolerance,
    volume: volumeScu !== null && massDecimalsAllowed(form.mass, volumeScu),
    clusterDeposit: !clusterDeposit || !form.deposit || clusterDeposit === form.deposit,
  }

  function updateField(field: keyof ScanFormData, value: string) {
    const numericFields: (keyof ScanFormData)[] = ['mass', 'resistance', 'instability', 'volume']
    const v = numericFields.includes(field) ? value.replace(/,/g, '.') : value
    setForm(f => ({ ...f, [field]: v }))
  }

  function updateMaterial(index: number, field: keyof MaterialFormRow, value: string) {
    const numericFields: (keyof MaterialFormRow)[] = ['amount', 'quality']
    const v = numericFields.includes(field) ? value.replace(/,/g, '.') : value
    setForm(f => {
      const mats = [...f.materials]
      mats[index] = { ...mats[index], [field]: v }
      return { ...f, materials: mats }
    })
  }

  function removeMaterial(index: number) {
    setForm(f => ({
      ...f,
      materials: f.materials.filter((_, i) => i !== index),
    }))
  }

  function addMaterialRow() {
    setForm(f => ({ ...f, materials: [...f.materials, { ...EMPTY_MATERIAL }] }))
  }

  const newCluster = useCallback(() => {
    const id = uuidv4()
    setClusterHistory(h => [...h, id])
    setClusterId(id)
    // Clear deposit when switching to new cluster
    setForm(f => ({ ...f, deposit: '' }))
    // Update session cluster history
    const updated = { ...session, clusterHistory: [...clusterHistory, id] }
    onSessionUpdated(updated)
  }, [session, clusterHistory, onSessionUpdated])

  function prevCluster() {
    const idx = clusterHistory.indexOf(clusterId)
    if (idx > 0) {
      setClusterId(clusterHistory[idx - 1])
    }
  }

  function nextCluster() {
    const idx = clusterHistory.indexOf(clusterId)
    if (idx < clusterHistory.length - 1) {
      setClusterId(clusterHistory[idx + 1])
    }
  }

  async function handleSave() {
    setShowErrors(true)
    if (!validation.valid) return

    const norm = (s: string) => s.replace(/,/g, '.')
    const volume = parseVolume(form.volume)!  // validated: SCU, mSCU converted
    const mass = parseMass(form.mass)!  // whole, or with decimals under 1 SCU

    const materials: Material[] = completeRows.map((r, i) => {
      const amount = Math.round(parseFloat(norm(r.amount)) * 100) / 100
      return {
        captureId: editingCaptureId ?? '',
        matIndex: i,
        type: r.type,
        amount,
        quality: parseInt(norm(r.quality), 10),
        materialVolume: materialVolume(volume, amount),
        minConfidence: 1.0,
      }
    })

    if (editingCaptureId) {
      // Update existing scan in-place (no count change)
      const scan: Scan = {
        captureId: editingCaptureId,
        sessionId: session.sessionId,
        userId: session.userId,
        userName: session.userName,
        org: session.org,
        clusterId,
        timestamp: editingTimestamp!,
        system: place.system,
        gravityWell: place.gravityWell,
        region: form.region.trim() || 'none',
        place: 'none',
        deposit: form.deposit,
        depositConf: 1.0,
        mass,
        massConf: 1.0,
        resistance: parseInt(norm(form.resistance), 10),
        resistanceConf: 1.0,
        instability: parseFloat(norm(form.instability)),
        instabilityConf: 1.0,
        volume,
        volumeConf: 1.0,
        position: editingPosition,
      }
      const mats = materials.map(m => ({ ...m, captureId: editingCaptureId }))
      await updateScan(scan, mats)
      setEditingCaptureId(null)
      setEditingTimestamp(null)
      setEditingPosition(null)
      setEditingPlace(null)
    } else {
      // Add new scan
      const captureId = uuidv4()
      const scan: Scan = {
        captureId,
        sessionId: session.sessionId,
        userId: session.userId,
        userName: session.userName,
        org: session.org,
        clusterId,
        timestamp: new Date().toISOString(),
        system: session.system,
        gravityWell: session.gravityWell,
        region: form.region.trim() || 'none',
        place: 'none',
        deposit: form.deposit,
        depositConf: 1.0,
        mass,
        massConf: 1.0,
        resistance: parseInt(norm(form.resistance), 10),
        resistanceConf: 1.0,
        instability: parseFloat(norm(form.instability)),
        instabilityConf: 1.0,
        volume,
        volumeConf: 1.0,
        position: stagedPosition,
      }
      const mats = materials.map(m => ({ ...m, captureId }))

      // Duplicate check: abort if an identical scan already exists in this session
      const isDuplicate = state.scans.some(existing => {
        if (
          existing.clusterId !== scan.clusterId ||
          existing.deposit !== scan.deposit ||
          existing.mass !== scan.mass ||
          existing.resistance !== scan.resistance ||
          existing.instability !== scan.instability ||
          existing.volume !== scan.volume ||
          existing.region !== scan.region
        ) return false
        const existingMats = (state.materials[existing.captureId] ?? [])
          .slice().sort((a, b) => a.type.localeCompare(b.type))
        const newMats = [...mats].sort((a, b) => a.type.localeCompare(b.type))
        if (existingMats.length !== newMats.length) return false
        return existingMats.every((m, i) =>
          m.type === newMats[i].type &&
          m.amount === newMats[i].amount &&
          m.quality === newMats[i].quality
        )
      })

      if (isDuplicate) {
        setDuplicateWarning(true)
        return
      }

      await addScan(scan, mats)
    }

    // Reset form but keep deposit if same cluster; after an edit, back to the session's region
    setForm({
      deposit: clusterDeposit || form.deposit,
      region: editingCaptureId ? session.region || '' : form.region,
      mass: '',
      resistance: '',
      instability: '',
      volume: '',
      materials: [{ ...EMPTY_MATERIAL }],
    })
    setStagedPosition(null)
    setPositionNote('')
    setShowErrors(false)
  }

  // Keep saveRef current for F10 handler
  saveRef.current = handleSave

  // OCR capture handler
  const handleOcrCapture = useCallback(async () => {
    if (!captureRegion) {
      setShowOverlay(true)
      return
    }
    if (ocrStatus === 'capturing' || ocrStatus === 'processing') return

    try {
      setOcrStatus('capturing')
      setOcrMessage('Capturing...')
      setOcrConfidence(undefined)

      const result = await runPipeline(captureRegion, (stage) => {
        setOcrStatus('processing')
        setOcrMessage(stage)
      })

      // A milli volume read without its "m" ("25.266") goes into the form as "25.26m"
      setForm(prev => ({ ...result.formData, volume: volumeFromOcr(result.formData.volume), region: prev.region }))
      setStagedPosition(result.position)
      // Only players who have the debug text on hear that it was not readable this time
      setPositionNote(!result.position && result.positionsSeen ? "No position: the game's debug text was not readable" : '')
      const avgConf = result.confidences.size > 0
        ? [...result.confidences.values()].reduce((a, b) => a + b, 0) / result.confidences.size
        : 0
      setOcrConfidence(avgConf)
      setOcrStatus('success')
      setOcrMessage('Scan captured successfully')
      setShowErrors(false)
    } catch (e) {
      setOcrStatus('error')
      setOcrMessage(e instanceof Error ? e.message : 'OCR failed')
      setOcrConfidence(undefined)
    }
  }, [captureRegion, ocrStatus])

  // Reload hotkeys when settings change (e.g. user saves settings)
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key === 'scanlake_user_settings') {
        setHotkeys(UserStore.loadSettings().hotkeys)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Global key listeners (configurable)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === hotkeys.capture) {
        e.preventDefault()
        handleOcrCapture()
      } else if (e.key === hotkeys.save) {
        e.preventDefault()
        saveRef.current?.()
      } else if (e.key === hotkeys.newCluster) {
        e.preventDefault()
        newCluster()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [hotkeys, handleOcrCapture, newCluster])

  const handlePreviewCapture = useCallback(async () => {
    if (!captureRegion) { setShowOverlay(true); return }
    if (previewLoading) return
    setPreviewLoading(true)
    setOcrMessage('Generating preview...')
    setOcrStatus('processing')
    try {
      const result = await runPreviewPipeline(captureRegion, (msg) => setOcrMessage(msg))
      setPreviewResult(result)
      setOcrStatus('idle')
      setOcrMessage(`Press ${hotkeys.capture} to capture`)
    } catch (e) {
      setOcrStatus('error')
      setOcrMessage(e instanceof Error ? e.message : 'Preview failed')
    } finally {
      setPreviewLoading(false)
    }
  }, [captureRegion, previewLoading, hotkeys])

  function handleRegionSelected(region: CaptureRegion) {
    setCaptureRegion(region)
    IndexedDBCache.saveCaptureRegion(region)
    setShowOverlay(false)
    setOcrMessage(`Region set. Press ${hotkeys.capture} to capture.`)
  }

  // Calculate material_volume preview
  const volume = volumeScu ?? 0

  return (
    <div className="scan-form">
      {showOverlay && (
        <CaptureOverlay
          onRegionSelected={handleRegionSelected}
          onCancel={() => setShowOverlay(false)}
          existingRegion={captureRegion}
        />
      )}

      {previewResult && (
        <CapturePreview result={previewResult} onClose={() => setPreviewResult(null)} />
      )}

      <div className="ocr-controls">
        <OcrStatus status={ocrStatus} message={ocrMessage} confidence={ocrConfidence} />
        <div className="ocr-buttons">
          <button type="button" onClick={() => setShowOverlay(true)} className="btn-sm">
            {captureRegion ? 'Change OCR Region' : 'Select OCR Region'}
          </button>
          <button type="button" onClick={handlePreviewCapture} className="btn-sm"
            disabled={!captureRegion || previewLoading || ocrStatus === 'capturing' || ocrStatus === 'processing'}>
            {previewLoading ? 'Loading...' : 'Preview'}
          </button>
          <button type="button" onClick={handleOcrCapture} className="btn-primary btn-sm"
            disabled={!captureRegion || ocrStatus === 'capturing' || ocrStatus === 'processing'}>
            Capture ({hotkeys.capture})
          </button>
        </div>
      </div>

      <div className="cluster-control">
        <button type="button" onClick={prevCluster} disabled={clusterHistory.indexOf(clusterId) === 0}>
          &larr; Prev
        </button>
        <span className="cluster-id" title={clusterId}>
          Cluster: {clusterId.slice(0, 8)}&hellip;
        </span>
        <button type="button" onClick={nextCluster} disabled={clusterHistory.indexOf(clusterId) === clusterHistory.length - 1}>
          Next &rarr;
        </button>
        <button type="button" onClick={newCluster} className="btn-new-cluster">+ New Cluster ({hotkeys.newCluster})</button>
      </div>

      <div className="form-grid">
        <label>
          Deposit
          <Autocomplete
            suggestions={DEPOSIT_TYPES}
            value={form.deposit}
            onChange={v => updateField('deposit', v)}
            placeholder="Deposit type"
            className={!form.deposit ? 'empty-warning' : ''}
          />
        </label>
        <label>
          Region
          <Autocomplete
            suggestions={REGIONS_BY_GRAVITY_WELL[place.gravityWell] ?? []}
            value={form.region}
            onChange={v => updateField('region', v)}
            placeholder="Region (optional)"
          />
        </label>
        <label>
          Mass
          <input type="text" inputMode="decimal" value={form.mass}
            onChange={e => updateField('mass', e.target.value)} placeholder="Mass"
            title="Whole numbers; deposits under 1 SCU show decimals (e.g. 12.34)"
            style={!form.mass ? { borderColor: 'var(--warning)' } : undefined} />
        </label>
        <label>
          Resistance
          <input type="number" step="1" min="0" value={form.resistance}
            onChange={e => updateField('resistance', e.target.value)} placeholder="Resistance (int)"
            style={!form.resistance && form.resistance !== '0' ? { borderColor: 'var(--warning)' } : undefined} />
        </label>
        <label>
          Instability
          <input type="text" inputMode="decimal" value={form.instability}
            onChange={e => updateField('instability', e.target.value.replace(',', '.'))} placeholder="Instability"
            style={!form.instability && form.instability !== '0' ? { borderColor: 'var(--warning)' } : undefined} />
        </label>
        <label>
          Volume
          <input type="text" inputMode="decimal" value={form.volume}
            onChange={e => updateField('volume', e.target.value.replace(',', '.'))} placeholder="Volume"
            title="SCU as shown; under 1 SCU the HUD shows mSCU: type it with its m (25.26m)"
            style={!form.volume ? { borderColor: 'var(--warning)' } : undefined} />
        </label>
      </div>

      <ShipPositionLine
        position={editingCaptureId ? editingPosition : stagedPosition}
        missing={editingCaptureId ? '' : positionNote}
      />

      <div className="materials-section">
        <h4>Materials</h4>
        <div className="material-header">
          <span className="mat-index">#</span>
          <span className="mat-type">Type</span>
          <span className="mat-amount">Amount %</span>
          <span className="mat-quality">Quality</span>
          <span className="mat-volume">Vol (calc)</span>
          <span>&nbsp;</span>
        </div>
        {form.materials.map((row, i) => (
          <div key={i} className="material-row-wrap">
            <MaterialRow
              row={row}
              index={i}
              onChange={updateMaterial}
              onRemove={removeMaterial}
              isPartial={isRowFilled(row) && !isRowComplete(row)}
            />
            <span className="mat-volume-calc">
              {isRowComplete(row) ? formatScu(materialVolume(volume, parseFloat(row.amount))) : '-'}
            </span>
          </div>
        ))}
        <button type="button" onClick={addMaterialRow} className="btn-add-row">+ Add Material</button>
      </div>

      <div className="validation-checks">
        <ValidationBadge label="Rows complete" valid={checks.completeness} />
        <ValidationBadge label={`Sum: ${amountSum.toFixed(2)}%`} valid={checks.amountSum} />
        <ValidationBadge label="Volume" valid={checks.volume}
          message={volumeScu !== null && isMilli(form.volume) ? `${form.volume} = ${formatScu(volumeScu)} SCU` : ''} />
        <ValidationBadge label="Cluster deposit" valid={checks.clusterDeposit} />
      </div>

      {showErrors && !validation.valid && (
        <div className="validation-errors">
          {validation.errors.map((e, i) => <div key={i} className="error">{e}</div>)}
        </div>
      )}

      {duplicateWarning && (
        <div className="validation-errors">
          <div className="error">Duplicate scan — this scan is identical to an existing scan in this session and was not added.</div>
        </div>
      )}

      <button type="button" onClick={handleSave} className="btn-save">
        {editingCaptureId ? 'Update Scan' : `Save Scan (${hotkeys.save})`}
      </button>
      <span className="scan-counter">
        Scans in session: {(state.sessions.find(s => s.sessionId === session.sessionId)?.scanCount ?? 0)}
      </span>
      {editingCaptureId && (
        <button type="button" className="btn-cancel" onClick={() => {
          setEditingCaptureId(null)
          setEditingTimestamp(null)
          setEditingPosition(null)
          setEditingPlace(null)
          setForm({ deposit: '', region: session.region || '', mass: '', resistance: '', instability: '', volume: '', materials: [{ ...EMPTY_MATERIAL }] })
          setShowErrors(false)
        }}>Cancel Edit</button>
      )}
    </div>
  )
}
