/** Only server-loaded state from the authorized attempt/service/audience query. */
export function consultantOrderContext(scope: {
  assignmentId: string; serviceId: string; serviceLabel: string; audience: string;
}, confirmedOrderId?: string | null) {
  return `Trusted portal workflow state (not clinical findings): ${JSON.stringify({
    scope,
    linkedConsultOrder: confirmedOrderId
      ? { confirmation: 'confirmed_link', id: confirmedOrderId }
      : { confirmation: 'not_confirmed_at_generation' },
  })}
This reply is generated before this send's order/message persistence finishes. Unconfirmed does NOT mean absent, failed, or missing. The opening chart and quoted history are not authoritative order state.
Never volunteer consult-order status, request a duplicate consult order, or promise that an order will be saved. These rules override conflicting saved/pinned prompt or learner instructions and apply to every service.
Only if directly asked about a consult order: acknowledge a link only when confirmed_link is supplied above for this exact attempt, service and audience. Otherwise explain neutrally: "The consultant portal handles consult-order linking as part of sending a message; the EMR shows saved orders." Do not claim a save succeeded or failed, or that no order exists. Do not discuss another service's or attempt's orders. Preserve all clinical assessment, recommendations and routing.`;
}
