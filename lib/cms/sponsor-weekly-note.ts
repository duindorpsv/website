export type SponsorWeeklyActionNote={
 id:string;
 weekStart:string;
 createdAt:string;
 mailStatus:'queued'|'accepted'|'failed'|'cancelled';
 acceptedAt:string;
 actions:{taskId:string;sponsorId:string;sponsorName:string;title:string;dueDate:string;status:'open'|'in-progress'}[];
};
