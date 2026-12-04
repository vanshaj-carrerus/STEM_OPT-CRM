import { makeSchema, makeAppendOnly, model } from "../base";

/** One completed periodic access review (long spec §14). Append-only evidence: who reviewed, when, what they saw. */
export interface IAccessReview {
  _id: string;
  reviewedBy: string;
  reviewerName: string;
  reviewedAt: Date;
  notes: string;
  snapshot: {
    userId: string;
    name: string;
    email: string;
    role: string;
    active: boolean;
    sensitiveGrants: string[];
    lastLoginAt: string | null;
    flags: string[];
  }[];
  totals: { users: number; flagged: number; superAdmins: number };
  createdAt: Date;
}

const schema = makeSchema<IAccessReview>(
  {
    reviewedBy: { type: String, required: true },
    reviewerName: { type: String, required: true },
    reviewedAt: { type: Date, required: true, default: () => new Date(), index: true },
    notes: { type: String, required: true },
    snapshot: { type: [Object], default: [] },
    totals: { type: Object, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
makeAppendOnly(schema);

export const AccessReview = model<IAccessReview>("AccessReview", schema, "access_reviews");
