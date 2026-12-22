export interface DownloadProgressLabel {
  percent: number | undefined;
  text: string;
}

function mib(bytes: number): string {
  return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
}

export function downloadProgressLabel(
  action: string, loaded: number, total: number,
): DownloadProgressLabel {
  let detail = mib(loaded);
  let percent: number | undefined;
  if (total > 0) {
    percent = Math.min(100, Math.floor(100 * loaded / total));
    detail = String(percent) + '% · ' + detail + ' / ' + mib(total);
  }
  return { percent, text: action + ' · ' + detail };
}
