import type { Schedule } from '../programs/types';

export type MediaStorageState = 'staging' | 'moving' | 'final' | 'move_failed';

export type MediaFile = {
  id: string; slot_id: string; original_filename: string; mime_type: string;
  byte_size: number; source: string; status: string; content_url: string;
  captured_at?: string; latitude?: number; longitude?: number; storage_state: MediaStorageState; storage_last_error?: string;
};

export type SlotSummary = {
  id?: string; code: string; label: string; stage: 'mesin' | 'dokumen' | 'penyerahan'; status: string;
  required?: boolean; min_files?: number; max_files?: number;
  media_kind?: 'image' | 'video' | 'image_video';
  input_source?: 'camera' | 'gallery' | 'both'; require_location?: boolean; require_captured_at?: boolean; files?: MediaFile[];
  /** Photos on this device that still have to be sent. */
  queued?: number;
};

export type DistributionSlot = {
	id: string; schedule_id: string; slot_number: number; status: 'open' | 'linked' | 'completed' | 'cancelled';
	distribution_date: string | null;
	/** Titik serah chosen in POS Dokumen. */
	handover_location_id?: string | null;
	handover_location_name?: string;
  allocation_id?: string; full_name?: string; nik?: string;
  sector_identifier?: string; address?: string; village?: string; district?: string; phone_number?: string;
  machine_option_code?: string; machine_serial_number?: string;
  hose_option_code?: string; hose_serial_number?: string;
  converter_option_code?: string; converter_serial_number?: string;
  documentation: SlotSummary[]; distributed_at?: string;
  needs_recompletion: boolean; reopened_at?: string; reopened_by?: string; reopened_stage?: RevisionStage; revision_reason?: string;
  recipient_signed_at?: string;
  /** Signed on this device, not sent yet. */
  local_signature?: string;
  revision_flags?: RevisionFlag[];
  /** POS Dokumen confirmation: KTP occupation, representative, land owner (null = not answered). */
  confirmation?: Confirmation;
  /** Whose place a substitute takes. */
  substitute_for?: { full_name: string; nik: string; reason: string } | null;
  created_at: string; updated_at: string;
};

export type Confirmation = {
  ktp_farmer: boolean | null; ktp_occupation: string;
  /** The registered name is not the one on the KTP, which replaced it. */
  name_differs?: boolean | null; ktp_name: string; registered_name: string;
  represented: boolean | null; representative_relation: string; representative_name: string;
  /** The right moved to another person. */
  substitute?: boolean | null;
  land_owner: '' | 'self' | 'family' | 'other'; land_owner_relation: string;
};

export type CreateSlotInput = {
	schedule_id: string;
	slot_number?: number;
};

export type RevisionStage = 'mesin' | 'dokumen' | 'penyerahan';
export type ReopenSlotInput = { schedule_id: string; slot_number: number; stage: RevisionStage; reason: string };
// full_name and nik correct the recipient's identity; left out, they stay as they are.
// A photo (media_id) or a piece of data (field) the central monitoring sent back.
export type RevisionFlag = { media_id: string; field?: string; slot_code: string; label: string; stage: string; reason: string };
export type UpdateRecipientInput = { schedule_id: string; slot_number: number; full_name?: string; nik?: string; address: string; village: string; district: string; phone_number: string; sector_identifier: string };
export type ReplaceRecipientInput = UpdateRecipientInput & { nik: string; full_name: string; reason: string; substitute: boolean };

// Mirrors distribution.CandidateLookup. "not_registered" is the only state that invites creating
// recipient data; every other state must be explained instead, otherwise the officer would try to
// add a NIK that already exists and hit the unique-NIK rejection.
export type CandidateLookupState = 'receivable' | 'needs_review' | 'not_available' | 'already_assigned' | 'previously_received' | 'not_registered';
export type CandidateLookup = {
  state: CandidateLookupState; full_name?: string; allocation_status?: string; distribution_number?: number;
};

export type RecipientReplacement = {
  id: string; slot_number: number;
  old_person_id: string; old_full_name: string;
  new_person_id: string; new_full_name: string;
  origin: 'existing_allocation' | 'new_allocation';
  reason: string; replaced_by_name?: string; replaced_at: string;
};

export type UpdateEquipmentInput = {
  machine_option_code: string; machine_serial_number: string;
  hose_option_code: string; hose_serial_number: string;
  converter_option_code: string; converter_serial_number: string;
};

export type CandidateMatch = {
  allocation_id: string; full_name: string; nik: string;
  sector_identifier: string; sector_identifier_type: string;
  address: string; village: string; district: string; phone_number: string;
  program_type: 'farmer' | 'fisherman';
  /** Told only of someone who cannot receive. */
  allocation_status?: 'replaced' | 'cancelled';
};

export type LinkSlotInput = {
  schedule_id: string; slot_number: number; nik: string;
  /** Names the recipient by itself: nik and full_name then correct their identity. */
  allocation_id?: string; full_name?: string;
  address: string; village: string; district: string; phone_number: string; sector_identifier: string;
};

/** What would go along when a number is moved to the right person. */
export type MovePreview = {
  /** Only what was typed at the number is listed; else everything the recipient has. */
  known: boolean;
  address: string; village: string; district: string; phone_number: string; sector_identifier: string; signed: boolean;
};

export type EquipmentOption = { code: string; brand: string; type?: string; spec?: string; is_default?: boolean };

export type SlotCatalogEntry = { slot_number: number; status: 'open' | 'linked' | 'completed' | 'cancelled'; documentation_complete: boolean; needs_recompletion?: boolean; revision_open?: boolean; /** Photos, but nobody knows whose. */ unlinked?: boolean; /** Changes of it wait on this device. */ pending?: boolean };

export type DataResponse<T> = { data: T };
export type ScheduleResponse = DataResponse<Schedule[]>;
