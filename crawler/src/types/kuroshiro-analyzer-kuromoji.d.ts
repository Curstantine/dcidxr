declare module "kuroshiro-analyzer-kuromoji" {
	import type { Analyzer } from "kuroshiro-enhance";

	export default class KuromojiAnalyzer implements Analyzer {
		constructor(options?: { dictPath?: string });
		init(): ReturnType<Analyzer["init"]>;
		parse(str: string): ReturnType<Analyzer["parse"]>;
	}
}
