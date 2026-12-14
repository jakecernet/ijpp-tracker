/** Prazno stanje seznama: ikona + kratko sporočilo. */
export default function EmptyState({ icon: Icon, children }) {
	return (
		<div className="empty-state" role="status">
			<span className="empty-state__icon" aria-hidden="true">
				<Icon size={28} strokeWidth={1.75} />
			</span>
			<p>{children}</p>
		</div>
	);
}
