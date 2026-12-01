export enum Feature {
	UNSPECIFIED = 0,
	SEARCH_WEB = 1,
	GENERATE_IMAGE = 2,
	BROWSER_URL = 3,
}

export const QrCodeLoginStatus = {
	PENDING: "PENDING",
	SCANNED: "SCANNED",
	CONFIRMED: "CONFIRMED",
	EXPIRED: "EXPIRED",
	CANCELLED: "CANCELLED",
} as const;

export type QrCodeLoginStatusValue =
	(typeof QrCodeLoginStatus)[keyof typeof QrCodeLoginStatus];
