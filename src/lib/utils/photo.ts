// Enough for a model to read small handwriting; more only costs time and money.
const MAX_SIDE = 1600;

/**
 * Redraws a photo, upright, as a JPEG of at most 1600 px a side. Redrawing also leaves out
 * its metadata, such as where it was taken. Throws if the browser can't open the image.
 */
export async function shrinkPhoto(file: File): Promise<Blob> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
		canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = '#fff'; // JPEG has no transparency
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
		if (!blob) throw new Error('Could not convert the image');
		return blob;
	} finally {
		URL.revokeObjectURL(url);
	}
}
