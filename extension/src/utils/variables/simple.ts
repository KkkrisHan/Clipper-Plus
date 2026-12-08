import { applyFilters } from '../filters';
import { resolveVariable, valueToString } from '../resolver';

export async function processSimpleVariable(variableString: string, variables: { [key: string]: any }, currentUrl: string): Promise<string> {
	const [variablePath, ...filterParts] = variableString.split('|').map(part => part.trim());

	const value = resolveVariable(variablePath, variables);

	const stringValue = valueToString(value);

	const filtersString = filterParts.join('|');
	return applyFilters(stringValue, filtersString, currentUrl);
}
