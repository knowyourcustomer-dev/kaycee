/**
 * applicant-view.ts: what an applicant gets to see of their own case. The API also
 * returns the risk rating, the decision and the AML results, which are for staff.
 * The fields are listed one by one, so a new field in the API stays on the server.
 */

import type { CaseDetail, OrgChartNode, UploadResult } from "./kyc-client";
import type { MemberEntry, MembersResponse } from "@/lib/member-resolve";

export function applicantCase(detail: CaseDetail) {
  const { caseCommonId, statusId, statusName, complete } = detail.caseDetail.details.common;
  return { caseDetail: { details: { common: { caseCommonId, statusId, statusName, complete } } } };
}

/** What the screen needs after an upload. The API also returns a link and a step id. */
export function uploadResult({ caseDocumentId, prevalidationMessages }: UploadResult) {
  return { caseDocumentId, prevalidationMessages };
}

type ApplicantNode = Pick<OrgChartNode, "name" | "role" | "shares" | "effectivePercentage"> & {
  officers: ApplicantNode[];
  shareholders: ApplicantNode[];
  others: ApplicantNode[];
};

export function applicantOrgChart(node: OrgChartNode): ApplicantNode {
  const { name, role, shares, effectivePercentage } = node;
  return {
    name,
    role,
    shares,
    effectivePercentage,
    officers: (node.officers ?? []).map(applicantOrgChart),
    shareholders: (node.shareholders ?? []).map(applicantOrgChart),
    others: (node.others ?? []).map(applicantOrgChart),
  };
}

export function applicantMembers(members: MembersResponse): MembersResponse {
  const entries = (list?: MemberEntry[] | null) =>
    (list ?? []).map(({ role, memberType, member }) => ({
      role,
      memberType,
      member: member && {
        rawName: member.rawName,
        firstName: member.firstName,
        lastName: member.lastName,
        name: member.name,
        entityName: member.entityName,
        caseCommonId: member.caseCommonId,
      },
    }));
  return {
    controllingEntitiesAndIndividuals: entries(members.controllingEntitiesAndIndividuals),
    shareholdersAndBeneficialOwners: entries(members.shareholdersAndBeneficialOwners),
    ultimateBeneficialOwners: entries(members.ultimateBeneficialOwners),
    personsWithSignificantControl: entries(members.personsWithSignificantControl),
  };
}
