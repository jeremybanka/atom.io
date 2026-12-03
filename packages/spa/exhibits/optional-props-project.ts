import type { ForwardableProps } from "@atom.io/spa"

// eslint-disable-next-line quotes -- TypeScript module augmentation requires a string literal.
declare module "@atom.io/spa/jsx-runtime" {
	namespace JSX {
		type LibraryManagedAttributes<_Component, Props> = ForwardableProps<Props>
	}
}
