const PRESENTATION_KEYS = new Set(['controls', 'flowNodeList', 'selectNodeObj', 'batchNodes', 'appList']);
const isEmpty = value => value === '' || value == null;

function cleanField(field) {
  if (!field || typeof field !== 'object' || Array.isArray(field)) return field;
  const result = {...field};
  const noSubActions = field.subActionFields == null
    || (Array.isArray(field.subActionFields) && field.subActionFields.length === 0);
  const unused = Object.hasOwn(field, 'fieldValue') && Object.hasOwn(field, 'fieldValueId')
    && field.custom === false && field.isClear === false && field.sourceType == null
    && isEmpty(field.fieldValue) && isEmpty(field.fieldValueId)
    && isEmpty(field.fieldValueType) && isEmpty(field.fieldValueDefault)
    && noSubActions;
  if (unused) {
    result.nodeId = '';
    result.sureNodeId = '';
  }
  if (Array.isArray(field.subActionFields)) result.subActionFields = field.subActionFields.map(cleanField);
  return result;
}

export function copyNodeConfig(node) {
  const config = Object.fromEntries(Object.entries(node).filter(([key]) => !PRESENTATION_KEYS.has(key)));
  if (Array.isArray(config.fields)) config.fields = config.fields.map(cleanField);
  return config;
}
