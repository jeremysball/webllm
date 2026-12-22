export class ModelNotPreparedError extends Error {
  constructor(model: string) {
    super(`${model} is not saved for this selection. ` +
      'Prepare the model first.');
    this.name = 'ModelNotPreparedError';
  }
}
