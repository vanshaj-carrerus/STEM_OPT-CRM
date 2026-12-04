import { makeSchema, model } from "../base";

/**
 * A legal hold freezes a candidate's records: while ANY active hold exists nothing about that candidate can be
 * disposed of, whatever the retention policy says. Holds are never deleted — releasing one records who, when and why.
 */
export interface ILegalHold {
  _id: string;
  candidateId: string;
  reason: string;
  placedBy: string;
  placedAt: Date;
  active: boolean;
  releasedBy?: string | null;
  releasedAt?: Date | null;
  releaseReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const schema = makeSchema<ILegalHold>({
  candidateId: { type: String, required: true, index: true },
  reason: { type: String, required: true },
  placedBy: { type: String, required: true },
  placedAt: { type: Date, required: true, default: () => new Date() },
  active: { type: Boolean, default: true, index: true },
  releasedBy: { type: String, default: null },
  releasedAt: { type: Date, default: null },
  releaseReason: String,
});
schema.index({ candidateId: 1, active: 1 });

export const LegalHold = model<ILegalHold>("LegalHold", schema, "legal_holds");
